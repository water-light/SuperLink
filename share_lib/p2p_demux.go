package sharelib

import (
	"bytes"
	"encoding/binary"
	"errors"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// RFC 5389 STUN magic cookie at bytes [4:8].
	stunMagicCookie uint32 = 0x2112A442

	// Light header-mask key so P2P QUIC packets aren't dropped by carrier QUIC DPI/QoS.
	slq1MaskKey   byte = 0x5A
	slq1MaskBytes int  = 48
)

var (
	slp2Magic     = []byte("SLP2")
	slp2PingFrame = []byte("SLP2PING")
	slp2PongFrame = []byte("SLP2PONG")
	slq1Magic     = []byte("SLQ1")
)

type stunPacket struct {
	data []byte
	from *net.UDPAddr
}

type punchEvent struct {
	from     *net.UDPAddr
	kind     string // "ping" | "pong"
	peerFP16 string // optional 16-hex-char sender TLS fingerprint prefix
}

// p2pPacketConn wraps a *net.UDPConn as a net.PacketConn shared between quic-go,
// the RFC 5389 STUN client, and the SLP2 UDP hole-punching engine.
//
// It intentionally does NOT implement SyscallConn or ReadMsgUDP so quic-go reads
// all packets through ReadFrom, enabling:
//   - STUN response demuxing on the exact QUIC port
//   - SLP2PING / SLP2PONG NAT hole-punching
//   - Transparent SLQ1 UDP header masking for P2P peers (bypasses ISP QUIC DPI/QoS)
//   - Cross-OS IPv4-mapped IPv6 ([::ffff:x.x.x.x]) address normalization
type p2pPacketConn struct {
	udp       *net.UDPConn
	localFP16 string

	mu          sync.Mutex
	stunWaiters map[[12]byte]chan stunPacket
	punchCh     chan punchEvent
	lastPunch   map[string]time.Time
	maskedPeers map[string]struct{}

	quicRecvCount atomic.Int64
	quicV4Recv    atomic.Int64
	quicV6Recv    atomic.Int64
	slq1RecvCount atomic.Int64
	writeErrCount atomic.Int64
	lastWriteErr  string
}

func newP2PPacketConn(udp *net.UDPConn, localCertFP string) *p2pPacketConn {
	fp16 := strings.ToLower(strings.TrimSpace(localCertFP))
	if len(fp16) > 16 {
		fp16 = fp16[:16]
	}
	return &p2pPacketConn{
		udp:         udp,
		localFP16:   fp16,
		stunWaiters: make(map[[12]byte]chan stunPacket),
		punchCh:     make(chan punchEvent, 128),
		lastPunch:   make(map[string]time.Time),
		maskedPeers: make(map[string]struct{}),
	}
}

func normalizeUDPAddr(u *net.UDPAddr) *net.UDPAddr {
	if u == nil {
		return nil
	}
	if v4 := u.IP.To4(); v4 != nil {
		return &net.UDPAddr{IP: v4, Port: u.Port}
	}
	return &net.UDPAddr{IP: append(net.IP(nil), u.IP...), Port: u.Port, Zone: u.Zone}
}

func normalizeNetAddr(addr net.Addr) net.Addr {
	if u, ok := addr.(*net.UDPAddr); ok && u != nil {
		return normalizeUDPAddr(u)
	}
	return addr
}

func (c *p2pPacketConn) EnableMaskFor(addr string) {
	u, err := net.ResolveUDPAddr("udp", addr)
	if err != nil {
		return
	}
	key := normalizeUDPAddr(u).String()
	c.mu.Lock()
	c.maskedPeers[key] = struct{}{}
	c.mu.Unlock()
}

func (c *p2pPacketConn) isMaskedPeer(addr net.Addr) bool {
	u, ok := addr.(*net.UDPAddr)
	if !ok || u == nil {
		return false
	}
	key := normalizeUDPAddr(u).String()
	c.mu.Lock()
	_, exists := c.maskedPeers[key]
	c.mu.Unlock()
	return exists
}

func (c *p2pPacketConn) ResetQUICStats() {
	c.quicRecvCount.Store(0)
	c.quicV4Recv.Store(0)
	c.quicV6Recv.Store(0)
	c.slq1RecvCount.Store(0)
	c.writeErrCount.Store(0)
	c.mu.Lock()
	c.lastWriteErr = ""
	c.mu.Unlock()
}

func (c *p2pPacketConn) QUICStats() (quicPkts, slq1Pkts, v4Pkts, v6Pkts, wErrs int64, lastWErr string) {
	c.mu.Lock()
	lastWErr = c.lastWriteErr
	c.mu.Unlock()
	return c.quicRecvCount.Load(), c.slq1RecvCount.Load(), c.quicV4Recv.Load(), c.quicV6Recv.Load(), c.writeErrCount.Load(), lastWErr
}

func (c *p2pPacketConn) recordQuicRecvFamily(addr net.Addr) {
	c.quicRecvCount.Add(1)
	if u, ok := addr.(*net.UDPAddr); ok && u != nil && u.IP != nil {
		if u.IP.To4() != nil {
			c.quicV4Recv.Add(1)
		} else {
			c.quicV6Recv.Add(1)
		}
	}
}

func (c *p2pPacketConn) buildPingFrame() []byte {
	if c.localFP16 == "" {
		return slp2PingFrame
	}
	return []byte("SLP2PING:" + c.localFP16)
}

func (c *p2pPacketConn) buildPongFrame() []byte {
	if c.localFP16 == "" {
		return slp2PongFrame
	}
	return []byte("SLP2PONG:" + c.localFP16)
}

// RegisterSTUNWaiter registers a one-shot waiter for a STUN response matching txID.
func (c *p2pPacketConn) RegisterSTUNWaiter(txID [12]byte) chan stunPacket {
	ch := make(chan stunPacket, 1)
	c.mu.Lock()
	c.stunWaiters[txID] = ch
	c.mu.Unlock()
	return ch
}

// UnregisterSTUNWaiter removes a STUN transaction waiter.
func (c *p2pPacketConn) UnregisterSTUNWaiter(txID [12]byte) {
	c.mu.Lock()
	delete(c.stunWaiters, txID)
	c.mu.Unlock()
}

// DrainPunchEvents clears stale punch events before starting a fresh punch session.
func (c *p2pPacketConn) DrainPunchEvents() {
	for {
		select {
		case <-c.punchCh:
		default:
			return
		}
	}
}

// PunchEvents returns a channel notified whenever an SLP2PING or SLP2PONG packet arrives.
func (c *p2pPacketConn) PunchEvents() <-chan punchEvent {
	return c.punchCh
}

// SendRawUDP writes an arbitrary UDP datagram (STUN or SLP2) through the shared socket.
func (c *p2pPacketConn) SendRawUDP(addr *net.UDPAddr, data []byte) error {
	if c == nil || c.udp == nil {
		return errors.New("p2p udp socket not initialized")
	}
	_, err := c.udp.WriteTo(data, addr)
	return err
}

// ReadFrom implements net.PacketConn. It intercepts STUN and SLP2 packets in-band,
// transparently unmasks SLQ1 P2P packets, normalizes dual-stack IPv4 addresses,
// and forwards QUIC packets directly to quic-go.
func (c *p2pPacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	for {
		n, addr, err := c.udp.ReadFrom(p)
		if err != nil {
			if isTransientUDPError(err) {
				continue
			}
			return n, addr, err
		}

		if n >= 20 && isSTUNPacket(p[:n]) {
			c.dispatchSTUN(p[:n], addr)
			continue
		}

		if n >= 8 && bytes.Equal(p[:4], slp2Magic) {
			c.handlePunchPacket(p[:n], addr)
			continue
		}

		normAddr := normalizeNetAddr(addr)

		if n > 4 && bytes.Equal(p[:4], slq1Magic) {
			// Auto-enable SLQ1 masking for replies back to this P2P peer.
			if u, ok := normAddr.(*net.UDPAddr); ok && u != nil {
				key := u.String()
				c.mu.Lock()
				c.maskedPeers[key] = struct{}{}
				c.mu.Unlock()
			}
			payloadLen := n - 4
			copy(p[:payloadLen], p[4:n])
			maskLimit := slq1MaskBytes
			if payloadLen < maskLimit {
				maskLimit = payloadLen
			}
			for i := 0; i < maskLimit; i++ {
				p[i] ^= slq1MaskKey ^ byte(i)
			}
			c.slq1RecvCount.Add(1)
			c.recordQuicRecvFamily(normAddr)
			return payloadLen, normAddr, nil
		}

		c.recordQuicRecvFamily(normAddr)
		return n, normAddr, nil
	}
}

func (c *p2pPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	if len(p) > 0 && len(p) <= 1400 && c.isMaskedPeer(addr) {
		buf := make([]byte, len(p)+4)
		copy(buf[0:4], slq1Magic)
		copy(buf[4:], p)
		maskLimit := slq1MaskBytes
		if len(p) < maskLimit {
			maskLimit = len(p)
		}
		for i := 0; i < maskLimit; i++ {
			buf[4+i] ^= slq1MaskKey ^ byte(i)
		}
		nw, err := c.udp.WriteTo(buf, addr)
		if err != nil {
			c.writeErrCount.Add(1)
			c.mu.Lock()
			c.lastWriteErr = err.Error()
			c.mu.Unlock()
			return 0, err
		}
		if nw >= 4 {
			return nw - 4, nil
		}
		return 0, nil
	}
	nw, err := c.udp.WriteTo(p, addr)
	if err != nil {
		c.writeErrCount.Add(1)
		c.mu.Lock()
		c.lastWriteErr = err.Error()
		c.mu.Unlock()
	}
	return nw, err
}

func (c *p2pPacketConn) Close() error {
	return c.udp.Close()
}

func (c *p2pPacketConn) LocalAddr() net.Addr {
	return c.udp.LocalAddr()
}

func (c *p2pPacketConn) SetDeadline(t time.Time) error {
	return c.udp.SetDeadline(t)
}

func (c *p2pPacketConn) SetReadDeadline(t time.Time) error {
	return c.udp.SetReadDeadline(t)
}

func (c *p2pPacketConn) SetWriteDeadline(t time.Time) error {
	return c.udp.SetWriteDeadline(t)
}

// SetReadBuffer delegates UDP kernel buffer tuning for quic-go.
func (c *p2pPacketConn) SetReadBuffer(bytes int) error {
	return c.udp.SetReadBuffer(bytes)
}

// SetWriteBuffer delegates UDP kernel buffer tuning for quic-go.
func (c *p2pPacketConn) SetWriteBuffer(bytes int) error {
	return c.udp.SetWriteBuffer(bytes)
}

func isSTUNPacket(pkt []byte) bool {
	// RFC 5389: top two bits of first byte are 00, magic cookie at bytes 4..7 is 0x2112A442.
	if len(pkt) < 20 {
		return false
	}
	if pkt[0]&0xC0 != 0 {
		return false
	}
	return binary.BigEndian.Uint32(pkt[4:8]) == stunMagicCookie
}

func (c *p2pPacketConn) dispatchSTUN(pkt []byte, from net.Addr) {
	var txID [12]byte
	copy(txID[:], pkt[8:20])

	c.mu.Lock()
	ch, ok := c.stunWaiters[txID]
	if ok {
		delete(c.stunWaiters, txID)
	}
	c.mu.Unlock()
	if !ok {
		return
	}

	cp := make([]byte, len(pkt))
	copy(cp, pkt)
	udpFrom, _ := from.(*net.UDPAddr)
	select {
	case ch <- stunPacket{data: cp, from: normalizeUDPAddr(udpFrom)}:
	default:
	}
}

func (c *p2pPacketConn) handlePunchPacket(pkt []byte, from net.Addr) {
	udpFrom, ok := from.(*net.UDPAddr)
	if !ok || udpFrom == nil {
		return
	}
	normFrom := normalizeUDPAddr(udpFrom)

	kind := ""
	peerFP16 := ""
	if bytes.HasPrefix(pkt, slp2PingFrame) {
		kind = "ping"
		if len(pkt) > 9 && pkt[8] == ':' {
			peerFP16 = strings.ToLower(strings.TrimSpace(string(pkt[9:])))
		}
		// Immediately echo SLP2PONG back through the open NAT pinhole.
		_, _ = c.udp.WriteTo(c.buildPongFrame(), udpFrom)
	} else if bytes.HasPrefix(pkt, slp2PongFrame) {
		kind = "pong"
		if len(pkt) > 9 && pkt[8] == ':' {
			peerFP16 = strings.ToLower(strings.TrimSpace(string(pkt[9:])))
		}
	} else {
		return
	}

	c.mu.Lock()
	c.lastPunch[normFrom.String()] = time.Now()
	c.mu.Unlock()

	select {
	case c.punchCh <- punchEvent{from: normFrom, kind: kind, peerFP16: peerFP16}:
	default:
	}
}

func isTransientUDPError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, net.ErrClosed) {
		return false
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return false
	}
	msg := strings.ToLower(err.Error())
	// Windows WSAECONNRESET (10054) happens when an outbound UDP punch hits a closed port;
	// ignoring it keeps quic-go's shared receive loop alive.
	if strings.Contains(msg, "forcibly closed") ||
		strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "wsarecvfrom") && strings.Contains(msg, "reset") {
		return true
	}
	return false
}
