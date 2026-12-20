package sharelib

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sync"
	"time"
)

const (
	stunMethodBindingRequest  uint16 = 0x0001
	stunMethodBindingResponse uint16 = 0x0101
	stunAttrMappedAddress     uint16 = 0x0001
	stunAttrXorMappedAddress  uint16 = 0x0020
)

// defaultSTUNServers mixes China-fast and global anycast public STUN servers.
var defaultSTUNServers = []string{
	"stun.miwifi.com:3478",
	"stun.qq.com:3478",
	"stun.cloudflare.com:3478",
	"stun.l.google.com:19302",
}

type stunProbeOutcome struct {
	server     string
	mappedAddr string
	ip         net.IP
	port       int
	rttMs      float64
	err        error
}

type stunSummary struct {
	mappedAddrs []string // deduplicated "ip:port" (IPv4 or [IPv6]:port)
	natType     string   // "open" | "cone" | "symmetric" | "unknown"
	serversHit  int
}

func buildSTUNBindingRequest(txID [12]byte) []byte {
	pkt := make([]byte, 20)
	binary.BigEndian.PutUint16(pkt[0:2], stunMethodBindingRequest)
	binary.BigEndian.PutUint16(pkt[2:4], 0) // message length
	binary.BigEndian.PutUint32(pkt[4:8], stunMagicCookie)
	copy(pkt[8:20], txID[:])
	return pkt
}

func parseSTUNBindingResponse(pkt []byte, expectedTxID [12]byte) (net.IP, int, error) {
	if len(pkt) < 20 {
		return nil, 0, errors.New("stun packet too short")
	}
	msgType := binary.BigEndian.Uint16(pkt[0:2])
	if msgType != stunMethodBindingResponse {
		return nil, 0, fmt.Errorf("unexpected stun msg type: 0x%04x", msgType)
	}
	msgLen := int(binary.BigEndian.Uint16(pkt[2:4]))
	if binary.BigEndian.Uint32(pkt[4:8]) != stunMagicCookie {
		return nil, 0, errors.New("invalid stun magic cookie")
	}
	for i := 0; i < 12; i++ {
		if pkt[8+i] != expectedTxID[i] {
			return nil, 0, errors.New("stun transaction id mismatch")
		}
	}
	end := 20 + msgLen
	if end > len(pkt) {
		end = len(pkt)
	}

	var fallbackIP net.IP
	var fallbackPort int

	pos := 20
	for pos+4 <= end {
		attrType := binary.BigEndian.Uint16(pkt[pos : pos+2])
		attrLen := int(binary.BigEndian.Uint16(pkt[pos+2 : pos+4]))
		pos += 4
		if pos+attrLen > end {
			break
		}
		val := pkt[pos : pos+attrLen]

		switch attrType {
		case stunAttrXorMappedAddress:
			if ip, port, err := decodeSTUNAddrAttr(val, true, expectedTxID); err == nil {
				return ip, port, nil
			}
		case stunAttrMappedAddress:
			if ip, port, err := decodeSTUNAddrAttr(val, false, expectedTxID); err == nil {
				fallbackIP = ip
				fallbackPort = port
			}
		}

		// Attributes are padded to 4-byte boundaries.
		padded := (attrLen + 3) &^ 3
		pos += padded
	}

	if fallbackIP != nil && fallbackPort > 0 {
		return fallbackIP, fallbackPort, nil
	}
	return nil, 0, errors.New("stun response missing mapped address")
}

func decodeSTUNAddrAttr(val []byte, xored bool, txID [12]byte) (net.IP, int, error) {
	if len(val) < 8 {
		return nil, 0, errors.New("stun address attribute too short")
	}
	family := val[1]
	port := int(binary.BigEndian.Uint16(val[2:4]))
	if xored {
		port ^= int(stunMagicCookie >> 16)
	}

	switch family {
	case 0x01: // IPv4
		if len(val) < 8 {
			return nil, 0, errors.New("invalid stun ipv4 attr")
		}
		ipBytes := make([]byte, 4)
		copy(ipBytes, val[4:8])
		if xored {
			var cookie [4]byte
			binary.BigEndian.PutUint32(cookie[:], stunMagicCookie)
			for i := 0; i < 4; i++ {
				ipBytes[i] ^= cookie[i]
			}
		}
		return net.IP(ipBytes), port, nil

	case 0x02: // IPv6
		if len(val) < 20 {
			return nil, 0, errors.New("invalid stun ipv6 attr")
		}
		ipBytes := make([]byte, 16)
		copy(ipBytes, val[4:20])
		if xored {
			var mask [16]byte
			binary.BigEndian.PutUint32(mask[0:4], stunMagicCookie)
			copy(mask[4:16], txID[:])
			for i := 0; i < 16; i++ {
				ipBytes[i] ^= mask[i]
			}
		}
		return net.IP(ipBytes), port, nil

	default:
		return nil, 0, fmt.Errorf("unsupported stun address family: 0x%02x", family)
	}
}

func probeSingleSTUN(ctx context.Context, demux *p2pPacketConn, server string) stunProbeOutcome {
	out := stunProbeOutcome{server: server}
	if demux == nil {
		out.err = errors.New("demux not initialized")
		return out
	}

	remoteUDP, err := net.ResolveUDPAddr("udp4", server)
	if err != nil {
		remoteUDP, err = net.ResolveUDPAddr("udp", server)
		if err != nil {
			out.err = err
			return out
		}
	}

	var txID [12]byte
	if _, err := rand.Read(txID[:]); err != nil {
		out.err = err
		return out
	}

	req := buildSTUNBindingRequest(txID)
	waiter := demux.RegisterSTUNWaiter(txID)
	defer demux.UnregisterSTUNWaiter(txID)

	start := time.Now()
	if err := demux.SendRawUDP(remoteUDP, req); err != nil {
		out.err = err
		return out
	}

	// One fast retransmission at 450ms in case the first UDP probe was dropped.
	retryTimer := time.NewTimer(450 * time.Millisecond)
	defer retryTimer.Stop()

	for {
		select {
		case pkt := <-waiter:
			ip, port, err := parseSTUNBindingResponse(pkt.data, txID)
			if err != nil {
				out.err = err
				return out
			}
			out.ip = ip
			out.port = port
			out.mappedAddr = net.JoinHostPort(ip.String(), fmt.Sprintf("%d", port))
			out.rttMs = round2(float64(time.Since(start).Microseconds()) / 1000.0)
			return out
		case <-retryTimer.C:
			_ = demux.SendRawUDP(remoteUDP, req)
		case <-ctx.Done():
			out.err = ctx.Err()
			return out
		}
	}
}

// probeSTUNParallel queries multiple STUN servers concurrently on the shared QUIC UDP socket
// and classifies the NAT mapping behavior ("open", "cone", "symmetric", or "unknown").
func probeSTUNParallel(ctx context.Context, demux *p2pPacketConn, servers []string, localIPs []string, localPort int) stunSummary {
	if len(servers) == 0 {
		servers = defaultSTUNServers
	}
	results := make([]stunProbeOutcome, len(servers))
	var wg sync.WaitGroup
	for i, srv := range servers {
		wg.Add(1)
		go func(idx int, addr string) {
			defer wg.Done()
			results[idx] = probeSingleSTUN(ctx, demux, addr)
		}(i, srv)
	}
	wg.Wait()

	localSet := make(map[string]struct{}, len(localIPs))
	for _, ip := range localIPs {
		localSet[ip] = struct{}{}
	}

	seen := make(map[string]struct{})
	var mappedAddrs []string
	var ports []int
	var ips []string

	for _, r := range results {
		if r.err != nil || r.ip == nil || r.port <= 0 {
			continue
		}
		if _, dup := seen[r.mappedAddr]; !dup {
			seen[r.mappedAddr] = struct{}{}
			mappedAddrs = append(mappedAddrs, r.mappedAddr)
		}
		ports = append(ports, r.port)
		ips = append(ips, r.ip.String())
	}

	summary := stunSummary{
		mappedAddrs: mappedAddrs,
		natType:     "unknown",
		serversHit:  len(ports),
	}
	if len(ports) == 0 {
		return summary
	}

	// Check if mapped IP matches a local interface IP and port matches localPort -> Open / Public IP!
	if len(ips) > 0 {
		if _, isLocal := localSet[ips[0]]; isLocal && ports[0] == localPort {
			summary.natType = "open"
			return summary
		}
	}

	// Compare external ports reported by >=2 different STUN servers:
	// Same external port -> Endpoint-Independent Mapping (Cone NAT, punch-friendly).
	// Different external ports -> Symmetric NAT (port changes per destination).
	if len(ports) >= 2 {
		allSame := true
		for i := 1; i < len(ports); i++ {
			if ports[i] != ports[0] || ips[i] != ips[0] {
				allSame = false
				break
			}
		}
		if allSame {
			summary.natType = "cone"
		} else {
			summary.natType = "symmetric"
		}
	} else {
		// Only one STUN server answered; optimistically treat as cone unless proven symmetric.
		summary.natType = "cone"
	}

	return summary
}

