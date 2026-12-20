package sharelib

import (
	"bytes"
	"compress/flate"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/quic-go/quic-go"
)

const (
	p2pTicketPrefixV1 = "SL1:"
	p2pTicketPrefixV2 = "SL2:"
	p2pTicketVersion  = 1
)

// P2PCandidate represents a reachable UDP endpoint advertised in an SL1 ticket.
type P2PCandidate struct {
	Type     string `json:"t"` // "lan" | "ipv6" | "upnp" | "stun"
	Addr     string `json:"a"` // "1.2.3.4:4433" or "[240e:...]:4433"
	Priority int    `json:"p"` // higher = preferred
}

// P2PTicket is the compact JSON payload encoded inside an SL1:... QR/text token.
type P2PTicket struct {
	V          int            `json:"v"`
	DeviceID   string         `json:"id"`
	DeviceName string         `json:"name"`
	Platform   string         `json:"pf"`
	CertFP     string         `json:"fp"` // 64-char SHA-256 hex of peer TLS cert
	NATType    string         `json:"nat"`
	Port       int            `json:"port"`
	CreatedAt  int64          `json:"ts"`
	Candidates []P2PCandidate `json:"c"`
}

// P2PGatherResult is returned as JSON from GatherP2PTicket.
type P2PGatherResult struct {
	Token           string    `json:"token"`
	Ticket          P2PTicket `json:"ticket"`
	LocalPort       int       `json:"localPort"`
	NATType         string    `json:"natType"`
	HasIPv6         bool      `json:"hasIpv6"`
	HasUPnP         bool      `json:"hasUpnp"`
	HasSTUN         bool      `json:"hasStun"`
	UPnPExternal    string    `json:"upnpExternal,omitempty"`
	STUNMapped      []string  `json:"stunMapped,omitempty"`
	PublicIPv6Addrs []string  `json:"publicIpv6Addrs,omitempty"`
	LanAddrs        []string  `json:"lanAddrs,omitempty"`
	KeepaliveActive bool      `json:"keepaliveActive"`
	ElapsedMs       int64     `json:"elapsedMs"`
}

// P2PConnectResult is returned as JSON from ConnectP2P and PunchP2P.
type P2PConnectResult struct {
	OK            bool    `json:"ok"`
	DeviceID      string  `json:"deviceId"`
	DeviceName    string  `json:"deviceName"`
	Platform      string  `json:"platform"`
	CertFP        string  `json:"certFp"`
	NATType       string  `json:"natType"`
	RemoteAddr    string  `json:"remoteAddr"`    // winning host:port (works for IPv4 & [IPv6]:port)
	Host          string  `json:"host"`          // pure IP (without brackets)
	Port          int     `json:"port"`          // winning UDP port
	CandidateType string  `json:"candidateType"` // "lan" | "ipv6" | "upnp" | "stun" | "punch"
	RTTMs         float64 `json:"rttMs"`
	TriedCount    int     `json:"triedCount"`
	NeedsPunch    bool    `json:"needsPunch,omitempty"`
	Error         string  `json:"error,omitempty"`
}

// encodeP2PTicket encodes a P2PTicket as a compact deflate-compressed "SL2:<base64url>" string
// so QR codes have ~2x fewer modules and scan instantaneously from phone cameras.
func encodeP2PTicket(t P2PTicket) (string, error) {
	if t.V == 0 {
		t.V = p2pTicketVersion
	}
	raw, err := json.Marshal(t)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	zw, err := flate.NewWriter(&buf, flate.BestCompression)
	if err == nil {
		_, wErr := zw.Write(raw)
		cErr := zw.Close()
		if wErr == nil && cErr == nil && buf.Len() < len(raw) {
			return p2pTicketPrefixV2 + base64.RawURLEncoding.EncodeToString(buf.Bytes()), nil
		}
	}
	return p2pTicketPrefixV1 + base64.RawURLEncoding.EncodeToString(raw), nil
}

// decodeP2PTicket parses "SL2:..." (compressed), legacy "SL1:...", or "superlink://p2p?t=..." into a P2PTicket.
func decodeP2PTicket(input string) (P2PTicket, error) {
	s := strings.TrimSpace(input)
	if s == "" {
		return P2PTicket{}, errors.New("P2P ticket is empty")
	}

	// Support deep-link URLs like superlink://p2p?t=SL2:...
	if strings.Contains(s, "://") {
		if u, err := url.Parse(s); err == nil {
			if q := u.Query().Get("t"); q != "" {
				s = strings.TrimSpace(q)
			}
		}
	}

	// Extract SL2:... or SL1:... if pasted alongside descriptive text (e.g. from WeChat/QQ chat copy).
	if idx := strings.Index(s, p2pTicketPrefixV2); idx >= 0 {
		s = s[idx:]
		if end := strings.IndexAny(s, " \r\n\t"); end > 0 {
			s = s[:end]
		}
	} else if idx := strings.Index(s, p2pTicketPrefixV1); idx >= 0 {
		s = s[idx:]
		if end := strings.IndexAny(s, " \r\n\t"); end > 0 {
			s = s[:end]
		}
	}

	compressed := false
	var b64 string
	switch {
	case strings.HasPrefix(s, p2pTicketPrefixV2):
		compressed = true
		b64 = strings.TrimPrefix(s, p2pTicketPrefixV2)
	case strings.HasPrefix(s, p2pTicketPrefixV1):
		b64 = strings.TrimPrefix(s, p2pTicketPrefixV1)
	default:
		return P2PTicket{}, errors.New("invalid ticket prefix (expected SL2:... or SL1:...)")
	}

	raw, err := base64.RawURLEncoding.DecodeString(b64)
	if err != nil {
		// Fall back to standard URL encoding with padding just in case.
		raw, err = base64.URLEncoding.DecodeString(b64)
		if err != nil {
			return P2PTicket{}, fmt.Errorf("invalid base64 in ticket: %w", err)
		}
	}

	if compressed {
		zr := flate.NewReader(bytes.NewReader(raw))
		inflated, zErr := io.ReadAll(io.LimitReader(zr, 64*1024))
		_ = zr.Close()
		if zErr != nil {
			return P2PTicket{}, fmt.Errorf("invalid compressed ticket: %w", zErr)
		}
		raw = inflated
	}

	var ticket P2PTicket
	if err := json.Unmarshal(raw, &ticket); err != nil {
		return P2PTicket{}, fmt.Errorf("invalid ticket JSON: %w", err)
	}
	if ticket.V != p2pTicketVersion {
		return P2PTicket{}, fmt.Errorf("unsupported ticket version: %d", ticket.V)
	}
	if len(ticket.Candidates) == 0 {
		return P2PTicket{}, errors.New("ticket contains no reachable candidates")
	}
	if len(ticket.CertFP) != 64 {
		return P2PTicket{}, errors.New("ticket missing valid SHA-256 TLS fingerprint")
	}
	return ticket, nil
}

// ParseP2PTicket validates an SL1:... ticket (or superlink://p2p?t=SL1:...) and returns its JSON representation.
func (n *QUICNode) ParseP2PTicket(token string) (string, error) {
	ticket, err := decodeP2PTicket(token)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(ticket)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// GatherP2PTicket probes local LAN IPv4, public IPv6, UPnP IGD port mapping, and public STUN servers
// in parallel on the shared QUIC UDP socket, starts a 10s NAT keepalive loop, and returns JSON P2PGatherResult.
func (n *QUICNode) GatherP2PTicket(deviceID, deviceName, platform string, timeoutMs int) (string, error) {
	start := time.Now()
	if timeoutMs <= 0 {
		timeoutMs = 3500
	}
	if timeoutMs < 800 {
		timeoutMs = 800
	}
	if timeoutMs > 12000 {
		timeoutMs = 12000
	}

	// Ensure QUIC dual-stack server is running on a stable UDP port.
	port := n.ServerPort()
	if !n.IsServerRunning() {
		var err error
		port, err = n.StartServer(4433)
		if err != nil {
			port, err = n.StartServer(0)
			if err != nil {
				return "", fmt.Errorf("failed to start QUIC server for P2P: %w", err)
			}
		}
	}

	n.mu.Lock()
	demux := n.serverDemux
	_, fp, err := n.ensureCertLocked()
	n.mu.Unlock()
	if err != nil {
		return "", err
	}
	if demux == nil {
		return "", errors.New("server UDP demux not ready")
	}

	lanV4s, pubV6s := detectLocalNetworkAddrs()

	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	var (
		wg        sync.WaitGroup
		stunRes   stunSummary
		upnpRes   *upnpPortMapping
		upnpMutex sync.Mutex
	)

	// 1) Parallel STUN probing on the exact QUIC UDP socket.
	wg.Add(1)
	go func() {
		defer wg.Done()
		stunCtx, stunCancel := context.WithTimeout(ctx, minDuration(time.Duration(timeoutMs)*time.Millisecond, 2600*time.Millisecond))
		defer stunCancel()
		stunRes = probeSTUNParallel(stunCtx, demux, defaultSTUNServers, lanV4s, port)
	}()

	// 2) Parallel UPnP IGD port mapping (strict short timeout so routers without UPnP never stall).
	if len(lanV4s) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			upnpCtx, upnpCancel := context.WithTimeout(ctx, minDuration(time.Duration(timeoutMs)*time.Millisecond, 1800*time.Millisecond))
			defer upnpCancel()
			if m, err := tryUPnPPortMap(upnpCtx, lanV4s[0], port); err == nil && m != nil {
				upnpMutex.Lock()
				upnpRes = m
				upnpMutex.Unlock()
			}
		}()
	}

	wg.Wait()

	// Remember UPnP mapping for clean DeletePortMapping on Close()/StopServer().
	if upnpRes != nil {
		n.mu.Lock()
		n.upnpMapping = upnpRes
		n.mu.Unlock()
	}

	// Assemble deduplicated, priority-sorted candidates.
	seen := make(map[string]struct{})
	var candidates []P2PCandidate
	addCand := func(typ, addr string, prio int) {
		if addr == "" {
			return
		}
		if _, dup := seen[addr]; dup {
			return
		}
		seen[addr] = struct{}{}
		candidates = append(candidates, P2PCandidate{
			Type:     typ,
			Addr:     addr,
			Priority: prio,
		})
	}

	portStr := fmt.Sprintf("%d", port)
	var lanAddrs []string
	for i, ip := range lanV4s {
		a := net.JoinHostPort(ip, portStr)
		lanAddrs = append(lanAddrs, a)
		addCand("lan", a, 100-i)
	}

	var ipv6Addrs []string
	for i, ip := range pubV6s {
		a := net.JoinHostPort(ip, portStr)
		ipv6Addrs = append(ipv6Addrs, a)
		addCand("ipv6", a, 85-i)
	}

	upnpExternal := ""
	if upnpRes != nil {
		upnpExternal = net.JoinHostPort(upnpRes.externalIP, fmt.Sprintf("%d", upnpRes.externalPort))
		addCand("upnp", upnpExternal, 75)
	}

	for i, mapped := range stunRes.mappedAddrs {
		addCand("stun", mapped, 60-i)
	}

	// Fallback to loopback if completely offline (useful for local tests).
	if len(candidates) == 0 {
		addCand("lan", net.JoinHostPort("127.0.0.1", portStr), 10)
	}

	natType := stunRes.natType
	if natType == "unknown" && upnpRes != nil {
		natType = "upnp"
	} else if natType == "unknown" && len(ipv6Addrs) > 0 {
		natType = "ipv6"
	}

	name := strings.TrimSpace(deviceName)
	if name == "" {
		name = "SuperLink"
	}
	pf := strings.TrimSpace(platform)
	if pf == "" {
		pf = "unknown"
	}

	ticket := P2PTicket{
		V:          p2pTicketVersion,
		DeviceID:   strings.TrimSpace(deviceID),
		DeviceName: name,
		Platform:   pf,
		CertFP:     fp,
		NATType:    natType,
		Port:       port,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: candidates,
	}

	token, err := encodeP2PTicket(ticket)
	if err != nil {
		return "", err
	}

	keepalive := len(stunRes.mappedAddrs) > 0
	if keepalive {
		n.startP2PKeepaliveLocked(demux)
	}

	res := P2PGatherResult{
		Token:           token,
		Ticket:          ticket,
		LocalPort:       port,
		NATType:         natType,
		HasIPv6:         len(ipv6Addrs) > 0,
		HasUPnP:         upnpRes != nil,
		HasSTUN:         len(stunRes.mappedAddrs) > 0,
		UPnPExternal:    upnpExternal,
		STUNMapped:      stunRes.mappedAddrs,
		PublicIPv6Addrs: ipv6Addrs,
		LanAddrs:        lanAddrs,
		KeepaliveActive: keepalive,
		ElapsedMs:       time.Since(start).Milliseconds(),
	}

	raw, err := json.Marshal(res)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (n *QUICNode) startP2PKeepaliveLocked(demux *p2pPacketConn) {
	n.StopP2PKeepalive()
	stopCh := make(chan struct{})
	n.mu.Lock()
	n.p2pKeepaliveStop = stopCh
	n.mu.Unlock()

	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()

		// Auto-stop keepalive after 10 minutes so idle apps don't drain battery.
		maxTimer := time.NewTimer(10 * time.Minute)
		defer maxTimer.Stop()

		var srvAddrs []*net.UDPAddr
		for _, s := range defaultSTUNServers {
			if a, err := net.ResolveUDPAddr("udp4", s); err == nil {
				srvAddrs = append(srvAddrs, a)
			}
		}

		for {
			select {
			case <-stopCh:
				return
			case <-maxTimer.C:
				n.StopP2PKeepalive()
				return
			case <-ticker.C:
				var txID [12]byte
				_, _ = rand.Read(txID[:])
				req := buildSTUNBindingRequest(txID)
				for _, a := range srvAddrs {
					_ = demux.SendRawUDP(a, req)
				}
			}
		}
	}()
}

// StopP2PKeepalive stops the background STUN NAT mapping keepalive loop.
func (n *QUICNode) StopP2PKeepalive() {
	n.mu.Lock()
	ch := n.p2pKeepaliveStop
	n.p2pKeepaliveStop = nil
	n.mu.Unlock()
	if ch != nil {
		close(ch)
	}
}

func (n *QUICNode) cleanupUPnPMapping() {
	n.mu.Lock()
	m := n.upnpMapping
	n.upnpMapping = nil
	n.mu.Unlock()
	if m != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
		defer cancel()
		_ = m.Delete(ctx)
	}
}

// ConnectP2P parses a remote SL1:... ticket, concurrently races all candidates using
// Happy Eyeballs priority staggering + TLS 1.3 SHA-256 certificate fingerprint pinning,
// sends SLP2 hole-punch probes to NAT candidates, and caches the winning QUIC connection.
func (n *QUICNode) ConnectP2P(remoteToken string, timeoutMs int) (string, error) {
	return n.connectOrPunchP2P(remoteToken, timeoutMs, false)
}

// PunchP2P performs active bidirectional UDP hole-punching (sending authenticated SLP2PING bursts,
// IPv6 firewall pinholes, symmetric port-prediction spray, mutual-TLS inbound handoff, and staggered
// QUIC handshake racing) for double-NAT scenarios.
func (n *QUICNode) PunchP2P(remoteToken string, durationMs int) (string, error) {
	if durationMs <= 0 {
		durationMs = 25000
	}
	return n.connectOrPunchP2P(remoteToken, durationMs, true)
}

// CancelP2PPunch cancels an in-progress ConnectP2P or PunchP2P operation.
func (n *QUICNode) CancelP2PPunch() bool {
	n.mu.Lock()
	cancel := n.p2pPunchCancel
	n.p2pPunchCancel = nil
	n.mu.Unlock()
	if cancel != nil {
		cancel()
		return true
	}
	return false
}

func (n *QUICNode) connectOrPunchP2P(remoteToken string, timeoutMs int, activePunch bool) (string, error) {
	ticket, err := decodeP2PTicket(remoteToken)
	if err != nil {
		return "", err
	}
	if timeoutMs <= 0 {
		timeoutMs = 6500
	}
	if timeoutMs < 1500 {
		timeoutMs = 1500
	}
	if timeoutMs > 30000 {
		timeoutMs = 30000
	}

	// Ensure local dual-stack server transport exists so outbound QUIC dials & UDP punches
	// share the exact same NAT-mapped UDP port. If not running yet, bind an ephemeral port
	// so client-only dials never collide with another local SuperLink instance on :4433.
	if !n.IsServerRunning() {
		if _, err := n.StartServer(0); err != nil {
			return "", fmt.Errorf("failed to start QUIC transport: %w", err)
		}
	}

	n.mu.Lock()
	tr := n.serverTransport
	demux := n.serverDemux
	selfTLS, localFP, certErr := n.ensureCertLocked()
	n.mu.Unlock()
	if certErr != nil {
		return "", certErr
	}
	if tr == nil || demux == nil {
		return "", errors.New("QUIC server transport not initialized")
	}

	remoteFP := strings.ToLower(strings.TrimSpace(ticket.CertFP))
	remoteFP16 := remoteFP
	if len(remoteFP16) > 16 {
		remoteFP16 = remoteFP16[:16]
	}

	cands := make([]P2PCandidate, len(ticket.Candidates))
	copy(cands, ticket.Candidates)
	sort.SliceStable(cands, func(i, j int) bool {
		return cands[i].Priority > cands[j].Priority
	})

	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	// Register canceller & mutual-TLS inbound waiter so if the peer punches into OUR server
	// (e.g. Symmetric 4G phone dialing our Cone Wi-Fi PC), we immediately win with that exact conn!
	inboundCh := make(chan *quic.Conn, 1)
	n.mu.Lock()
	if n.p2pPunchCancel != nil {
		n.p2pPunchCancel()
	}
	n.p2pPunchCancel = cancel
	n.p2pInboundWaiters[remoteFP] = inboundCh
	n.mu.Unlock()

	defer func() {
		n.mu.Lock()
		if cur, ok := n.p2pInboundWaiters[remoteFP]; ok && cur == inboundCh {
			delete(n.p2pInboundWaiters, remoteFP)
		}
		n.p2pPunchCancel = nil
		n.mu.Unlock()
	}()

	// Enable transparent SLQ1 UDP masking for remote P2P candidates (non-LAN) so Chinese
	// 4G/5G/PPPoE ISP QUIC DPI & QoS policies never drop our QUIC Initial handshakes.
	demux.ResetQUICStats()
	for _, c := range cands {
		if c.Type != "lan" {
			demux.EnableMaskFor(c.Addr)
		}
	}

	pingFrame := demux.buildPingFrame()

	// Build punch targets: ALWAYS punch ipv6, upnp, stun (opens router IPv6 SPI firewall,
	// Windows Firewall stateful pinhole, AND IPv4 NAT pinhole on the exact shared UDP port).
	punchStop := make(chan struct{})
	defer close(punchStop)
	if activePunch {
		demux.DrainPunchEvents()
	}
	go func() {
		var primaryTargets []*net.UDPAddr
		var sprayTargets []*net.UDPAddr
		seenTarget := make(map[string]struct{})

		for _, c := range cands {
			if c.Type == "stun" || c.Type == "upnp" || c.Type == "ipv6" || activePunch {
				if u, err := net.ResolveUDPAddr("udp", c.Addr); err == nil {
					nu := normalizeUDPAddr(u)
					k := nu.String()
					if _, dup := seenTarget[k]; !dup {
						seenTarget[k] = struct{}{}
						primaryTargets = append(primaryTargets, nu)
					}
					// Prepare adjacent-port prediction spray for symmetric NAT port drift.
					if activePunch && c.Type == "stun" && nu.IP.To4() != nil && nu.Port > 1024 {
						for delta := -8; delta <= 40; delta++ {
							if delta == 0 {
								continue
							}
							p := nu.Port + delta
							if p <= 1024 || p > 65535 {
								continue
							}
							sprayTargets = append(sprayTargets, &net.UDPAddr{IP: nu.IP, Port: p})
						}
					}
				}
			}
		}
		if len(primaryTargets) == 0 {
			return
		}

		interval := 220 * time.Millisecond
		if activePunch {
			interval = 140 * time.Millisecond
		}
		sendPrimary := func() {
			for _, u := range primaryTargets {
				_ = demux.SendRawUDP(u, pingFrame)
			}
		}
		sendSpray := func() {
			for _, u := range sprayTargets {
				_ = demux.SendRawUDP(u, pingFrame)
			}
		}

		sendPrimary()
		if activePunch && strings.EqualFold(ticket.NATType, "symmetric") && len(sprayTargets) > 0 {
			sendSpray()
		}

		t := time.NewTicker(interval)
		defer t.Stop()
		tickCount := 0
		for {
			select {
			case <-punchStop:
				return
			case <-ctx.Done():
				return
			case <-t.C:
				tickCount++
				sendPrimary()
				// Spray predicted adjacent ports every ~2.1s in activePunch mode (covers sequential CGNAT drift).
				if activePunch && len(sprayTargets) > 0 && tickCount%15 == 0 {
					sendSpray()
				}
			}
		}
	}()

	type dialAttempt struct {
		cand      P2PCandidate
		conn      *quic.Conn
		rttMs     float64
		isInbound bool
		err       error
	}

	winCh := make(chan dialAttempt, len(cands)+4)
	var (
		wg               sync.WaitGroup
		lastErr          error
		errMu            sync.Mutex
		punchPktsRecv    int
		lastPunchAddr    string
		punchStatsMu     sync.Mutex
		triedCnt         = len(cands)
		peerIsTieWinner  = localFP > remoteFP // Deterministic stagger avoids dual QUIC Initial collision
	)

	tlsConf := clientTLSConfigWithPinAndSelf(remoteFP, selfTLS.Certificates)

	// Watcher 1: Inbound Mutual-TLS QUIC acceptance (if peer successfully punched into US!).
	wg.Add(1)
	go func() {
		defer wg.Done()
		select {
		case <-ctx.Done():
			return
		case inConn := <-inboundCh:
			if inConn == nil {
				return
			}
			remAddr := normalizeRemoteAddrString(inConn.RemoteAddr())
			select {
			case winCh <- dialAttempt{
				cand:      P2PCandidate{Type: "punch", Addr: remAddr},
				conn:      inConn,
				rttMs:     1,
				isInbound: true,
			}:
			default:
			}
		}
	}()

	// Watcher 2: Active SLP2PING / SLP2PONG pinhole detector -> immediately dials the live source IP:port!
	wg.Add(1)
	go func() {
		defer wg.Done()
		triedDynamic := make(map[string]time.Time)
		for {
			select {
			case <-ctx.Done():
				return
			case ev := <-demux.PunchEvents():
				if ev.from == nil {
					continue
				}
				// If packet carried a fingerprint prefix, ignore unrelated peers.
				if ev.peerFP16 != "" && ev.peerFP16 != remoteFP16 {
					continue
				}
				addrStr := ev.from.String()
				punchStatsMu.Lock()
				punchPktsRecv++
				lastPunchAddr = addrStr
				punchStatsMu.Unlock()

				// Enable SLQ1 masking on the live pinhole address before dialing it.
				demux.EnableMaskFor(addrStr)

				if lastTry, seen := triedDynamic[addrStr]; seen && time.Since(lastTry) < 2200*time.Millisecond {
					continue
				}
				triedDynamic[addrStr] = time.Now()

				go func(u *net.UDPAddr, a string) {
					// Slight stagger for one side so both peers don't collide Initial packets on the same pinhole.
					if peerIsTieWinner {
						select {
						case <-time.After(220 * time.Millisecond):
						case <-ctx.Done():
							return
						}
					}
					dCtx, dCancel := context.WithTimeout(ctx, 4200*time.Millisecond)
					defer dCancel()
					t0 := time.Now()
					conn, err := tr.Dial(dCtx, u, tlsConf.Clone(), highPerfQUICConfig())
					if err == nil && conn != nil {
						rtt := round2(float64(time.Since(t0).Microseconds()) / 1000.0)
						select {
						case winCh <- dialAttempt{
							cand:  P2PCandidate{Type: "punch", Addr: a},
							conn:  conn,
							rttMs: rtt,
						}:
						default:
							_ = conn.CloseWithError(0, "lost race")
						}
					} else if err != nil {
						errMu.Lock()
						lastErr = err
						errMu.Unlock()
					}
				}(ev.from, addrStr)
			}
		}
	}()

	// Happy Eyeballs concurrent racing across advertised candidates.
	for _, cand := range cands {
		wg.Add(1)
		go func(c P2PCandidate) {
			defer wg.Done()

			var delay time.Duration
			if !activePunch {
				switch c.Type {
				case "lan":
					delay = 0
				case "ipv6":
					delay = 120 * time.Millisecond
				case "upnp":
					delay = 220 * time.Millisecond
				default: // stun
					delay = 320 * time.Millisecond
				}
			} else if peerIsTieWinner {
				delay = 350 * time.Millisecond
			}
			if delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-timer.C:
				case <-ctx.Done():
					timer.Stop()
					return
				}
			}

			remoteUDP, err := net.ResolveUDPAddr("udp", c.Addr)
			if err != nil {
				errMu.Lock()
				if c.Type != "lan" || lastErr == nil {
					lastErr = err
				}
				errMu.Unlock()
				return
			}
			remoteUDP = normalizeUDPAddr(remoteUDP)

			// Use generous 4.2s per-attempt QUIC handshake timeout so NAT hole-punching
			// never aborts a valid handshake mid-flight!
			attempts := 1
			if activePunch {
				attempts = 6
			}
			for attempt := 0; attempt < attempts; attempt++ {
				if ctx.Err() != nil {
					return
				}
				attemptCtx := ctx
				var attemptCancel context.CancelFunc
				if activePunch {
					attemptCtx, attemptCancel = context.WithTimeout(ctx, 4200*time.Millisecond)
				}
				t0 := time.Now()
				conn, err := tr.Dial(attemptCtx, remoteUDP, tlsConf.Clone(), highPerfQUICConfig())
				if attemptCancel != nil {
					attemptCancel()
				}
				if err == nil && conn != nil {
					rtt := round2(float64(time.Since(t0).Microseconds()) / 1000.0)
					select {
					case winCh <- dialAttempt{cand: c, conn: conn, rttMs: rtt}:
					default:
						_ = conn.CloseWithError(0, "lost race")
					}
					return
				}
				errMu.Lock()
				if c.Type != "lan" || lastErr == nil {
					lastErr = err
				}
				errMu.Unlock()
				// Abort immediately on certificate fingerprint mismatch (security violation!).
				if err != nil && strings.Contains(err.Error(), "fingerprint mismatch") {
					cancel()
					return
				}
				if activePunch && ctx.Err() == nil {
					select {
					case <-time.After(450 * time.Millisecond):
					case <-ctx.Done():
						return
					}
				}
			}
		}(cand)
	}

	doneCh := make(chan struct{})
	go func() {
		wg.Wait()
		close(doneCh)
	}()

	var winner *dialAttempt
	select {
	case w := <-winCh:
		winner = &w
		cancel() // Stop slower racing attempts immediately.
	case <-doneCh:
		select {
		case w := <-winCh:
			winner = &w
		default:
		}
	case <-ctx.Done():
		select {
		case w := <-winCh:
			winner = &w
		default:
		}
	}

	// Drain any extra racing winners so we don't leak connections.
	go func() {
		<-doneCh
		for {
			select {
			case extra := <-winCh:
				if extra.conn != nil && !extra.isInbound {
					_ = extra.conn.CloseWithError(0, "lost race")
				}
			default:
				return
			}
		}
	}()

	if winner == nil || winner.conn == nil {
		errMsg := "all P2P candidates timed out"
		errMu.Lock()
		if lastErr != nil {
			errMsg = lastErr.Error()
		}
		errMu.Unlock()

		punchStatsMu.Lock()
		gotPunch := punchPktsRecv
		punchFrom := lastPunchAddr
		punchStatsMu.Unlock()
		quicPkts, slq1Pkts, v4Pkts, v6Pkts, wErrs, lastWErr := demux.QUICStats()

		if strings.Contains(errMsg, "fingerprint mismatch") {
			return "", fmt.Errorf("P2P connect failed (%d candidates tried): %s", triedCnt, errMsg)
		}

		diag := fmt.Sprintf("对方NAT=%s, 洞口=%s, 打洞包=%d, QUIC=%d(v4=%d/v6=%d/SLQ1=%d)", ticket.NATType, punchFrom, gotPunch, quicPkts, v4Pkts, v6Pkts, slq1Pkts)
		if wErrs > 0 {
			diag += fmt.Sprintf(", 写错误=%d(%s)", wErrs, lastWErr)
		}
		if gotPunch == 0 {
			diag += "（请确认双方已互发最新口令并在25秒内同时点打洞；若开启了梯子/代理TUN或双方均为对称NAT，请关闭代理UDP转发或开启IPv6）"
		}
		return "", fmt.Errorf("P2P 打洞超时 [%s]: %s", diag, errMsg)
	}

	winningAddr := winner.cand.Addr
	n.mu.Lock()
	n.pinnedFingerprints[winningAddr] = remoteFP
	n.mu.Unlock()
	if !winner.isInbound {
		n.registerOutboundConn(winningAddr, winner.conn, nil, nil)
	}

	// Measure true QUIC Ping RTT over the newly pinned bidirectional connection.
	if pingRTT, err := n.Ping(winningAddr, 2500); err == nil && pingRTT > 0 {
		winner.rttMs = pingRTT
	}

	host, portStr, _ := net.SplitHostPort(winningAddr)
	portNum := ticket.Port
	if portStr != "" {
		_, _ = fmt.Sscanf(portStr, "%d", &portNum)
	}

	res := P2PConnectResult{
		OK:            true,
		DeviceID:      ticket.DeviceID,
		DeviceName:    ticket.DeviceName,
		Platform:      ticket.Platform,
		CertFP:        ticket.CertFP,
		NATType:       ticket.NATType,
		RemoteAddr:    winningAddr,
		Host:          host,
		Port:          portNum,
		CandidateType: winner.cand.Type,
		RTTMs:         winner.rttMs,
		TriedCount:    triedCnt,
	}
	raw, err := json.Marshal(res)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}
