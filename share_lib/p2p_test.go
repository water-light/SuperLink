package sharelib

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

// startMockSTUNServer runs a minimal RFC 5389 STUN server replying with XOR-MAPPED-ADDRESS.
func startMockSTUNServer(t *testing.T) (string, func()) {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("mock STUN listen failed: %v", err)
	}
	stop := make(chan struct{})
	go func() {
		buf := make([]byte, 1024)
		for {
			n, from, err := conn.ReadFromUDP(buf)
			if err != nil {
				select {
				case <-stop:
					return
				default:
					continue
				}
			}
			if n < 20 || binary.BigEndian.Uint16(buf[0:2]) != stunMethodBindingRequest {
				continue
			}
			// Build 32-byte STUN Binding Response with XOR-MAPPED-ADDRESS (IPv4)
			resp := make([]byte, 32)
			binary.BigEndian.PutUint16(resp[0:2], stunMethodBindingResponse)
			binary.BigEndian.PutUint16(resp[2:4], 12) // 4-byte attr hdr + 8-byte IPv4 attr
			binary.BigEndian.PutUint32(resp[4:8], stunMagicCookie)
			copy(resp[8:20], buf[8:20]) // echo txID

			// Attr header: XOR-MAPPED-ADDRESS (0x0020), len 8
			binary.BigEndian.PutUint16(resp[20:22], stunAttrXorMappedAddress)
			binary.BigEndian.PutUint16(resp[22:24], 8)
			resp[24] = 0x00
			resp[25] = 0x01 // IPv4
			xPort := uint16(from.Port) ^ uint16(stunMagicCookie>>16)
			binary.BigEndian.PutUint16(resp[26:28], xPort)
			ip4 := from.IP.To4()
			var cookie [4]byte
			binary.BigEndian.PutUint32(cookie[:], stunMagicCookie)
			for i := 0; i < 4; i++ {
				resp[28+i] = ip4[i] ^ cookie[i]
			}
			_, _ = conn.WriteToUDP(resp, from)
		}
	}()
	return conn.LocalAddr().String(), func() {
		close(stop)
		_ = conn.Close()
	}
}

func TestSTUNAndQUICSharedSocketDemux(t *testing.T) {
	mockSrv1, stop1 := startMockSTUNServer(t)
	defer stop1()
	mockSrv2, stop2 := startMockSTUNServer(t)
	defer stop2()

	node := NewQUICNode()
	defer node.Close()

	port, err := node.StartServer(0)
	if err != nil {
		t.Fatalf("StartServer failed: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	summary := probeSTUNParallel(ctx, node.serverDemux, []string{mockSrv1, mockSrv2}, []string{"10.0.0.5"}, port)
	if summary.serversHit != 2 {
		t.Fatalf("expected 2 STUN servers hit, got %d", summary.serversHit)
	}
	if summary.natType != "cone" {
		t.Fatalf("expected cone NAT classification for consistent loopback port, got %q", summary.natType)
	}
	wantAddr := fmt.Sprintf("127.0.0.1:%d", port)
	if len(summary.mappedAddrs) == 0 || summary.mappedAddrs[0] != wantAddr {
		t.Fatalf("expected mappedAddr %s, got %v", wantAddr, summary.mappedAddrs)
	}

	// Verify QUIC Ping still works cleanly on the exact same shared UDP socket!
	client := NewQUICNode()
	defer client.Close()
	rtt, err := client.Ping(wantAddr, 3000)
	if err != nil {
		t.Fatalf("QUIC Ping on shared STUN/QUIC socket failed: %v", err)
	}
	if rtt < 0 {
		t.Fatalf("unexpected negative RTT: %v", rtt)
	}
}

func TestP2PTicketCodec(t *testing.T) {
	fp := strings.Repeat("a", 64)
	orig := P2PTicket{
		V:          1,
		DeviceID:   "dev-123",
		DeviceName: "My-iPhone",
		Platform:   "ios",
		CertFP:     fp,
		NATType:    "cone",
		Port:       4433,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{
			{Type: "lan", Addr: "192.168.1.10:4433", Priority: 100},
			{Type: "ipv6", Addr: "[240e:1234::1]:4433", Priority: 85},
		},
	}

	token, err := encodeP2PTicket(orig)
	if err != nil {
		t.Fatalf("encodeP2PTicket failed: %v", err)
	}
	if !strings.HasPrefix(token, "SL2:") && !strings.HasPrefix(token, "SL1:") {
		t.Fatalf("expected SL2: or SL1: prefix, got %s", token)
	}

	// Test raw decode, deep-link URL decode, and chat-pasted text extraction.
	inputs := []string{
		token,
		"superlink://p2p?t=" + token,
		"发你 SuperLink P2P 连接码：" + token + " 复制即可直连",
	}
	for _, in := range inputs {
		got, err := decodeP2PTicket(in)
		if err != nil {
			t.Fatalf("decodeP2PTicket(%q) failed: %v", in, err)
		}
		if got.DeviceID != orig.DeviceID || got.CertFP != orig.CertFP || len(got.Candidates) != 2 {
			t.Fatalf("decoded ticket mismatch: %+v", got)
		}
	}
}

type p2pChatCollector struct {
	mu    sync.Mutex
	chats []QUICChatEvent
	ch    chan QUICChatEvent
}

func (c *p2pChatCollector) OnPeerConnected(string)    {}
func (c *p2pChatCollector) OnMessage(string, string)  {}
func (c *p2pChatCollector) OnClipboardReceived(string) {}
func (c *p2pChatCollector) OnFileReceived(string)     {}
func (c *p2pChatCollector) OnTransferProgress(string) {}
func (c *p2pChatCollector) OnError(int, string)       {}
func (c *p2pChatCollector) OnChatReceived(raw string) {
	var ev QUICChatEvent
	if err := json.Unmarshal([]byte(raw), &ev); err == nil {
		c.mu.Lock()
		c.chats = append(c.chats, ev)
		c.mu.Unlock()
		select {
		case c.ch <- ev:
		default:
		}
	}
}

func TestP2PConnectPinnedTLSAndBidirectionalChat(t *testing.T) {
	nodeB := NewQUICNode()
	defer nodeB.Close()
	recvB := &p2pChatCollector{ch: make(chan QUICChatEvent, 4)}
	nodeB.SetListener(recvB)

	portB, err := nodeB.StartServer(0)
	if err != nil {
		t.Fatalf("nodeB StartServer failed: %v", err)
	}

	ticketB := P2PTicket{
		V:          1,
		DeviceID:   "peer-B",
		DeviceName: "Desktop-B",
		Platform:   "windows",
		CertFP:     nodeB.CertFingerprint(),
		NATType:    "cone",
		Port:       portB,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{
			// Unreachable dummy candidate first to prove Happy Eyeballs concurrent racing works
			{Type: "lan", Addr: "198.51.100.1:4433", Priority: 100},
			{Type: "stun", Addr: fmt.Sprintf("127.0.0.1:%d", portB), Priority: 60},
		},
	}
	tokenB, err := encodeP2PTicket(ticketB)
	if err != nil {
		t.Fatalf("encodeP2PTicket failed: %v", err)
	}

	nodeA := NewQUICNode()
	defer nodeA.Close()
	recvA := &p2pChatCollector{ch: make(chan QUICChatEvent, 4)}
	nodeA.SetListener(recvA)

	resJSON, err := nodeA.ConnectP2P(tokenB, 5000)
	if err != nil {
		t.Fatalf("ConnectP2P failed: %v", err)
	}

	var res P2PConnectResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatalf("unmarshal P2PConnectResult failed: %v", err)
	}
	if !res.OK || res.RemoteAddr != fmt.Sprintf("127.0.0.1:%d", portB) || (res.CandidateType != "stun" && res.CandidateType != "punch") {
		t.Fatalf("unexpected P2PConnectResult: %+v", res)
	}

	// Forward direction: A -> B chat over pinned P2P QUIC connection
	if _, err := nodeA.SendChat(res.RemoteAddr, "m1", "peer-A", "Phone-A", "android", "Hello over P2P!", "text", "", ""); err != nil {
		t.Fatalf("SendChat A->B failed: %v", err)
	}
	var evB QUICChatEvent
	select {
	case evB = <-recvB.ch:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for chat on nodeB")
	}
	if evB.Content != "Hello over P2P!" {
		t.Fatalf("unexpected chat content on B: %q", evB.Content)
	}

	// Reverse direction: B -> A replying to evB.RemoteAddr reusing the ALREADY-OPEN QUIC connection!
	if _, err := nodeB.SendChat(evB.RemoteAddr, "m2", "peer-B", "Desktop-B", "windows", "Reverse reply through NAT!", "text", "", ""); err != nil {
		t.Fatalf("SendChat B->A reverse reply failed: %v", err)
	}
	select {
	case evA := <-recvA.ch:
		if evA.Content != "Reverse reply through NAT!" {
			t.Fatalf("unexpected chat content on A: %q", evA.Content)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for reverse chat on nodeA")
	}
}

func TestP2PRejectsWrongCertFingerprint(t *testing.T) {
	nodeB := NewQUICNode()
	defer nodeB.Close()
	portB, err := nodeB.StartServer(0)
	if err != nil {
		t.Fatalf("nodeB StartServer failed: %v", err)
	}

	badTicket := P2PTicket{
		V:          1,
		DeviceID:   "peer-B",
		DeviceName: "Fake-Peer",
		Platform:   "windows",
		CertFP:     strings.Repeat("0", 64), // Wrong SHA-256 fingerprint
		NATType:    "open",
		Port:       portB,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{
			{Type: "lan", Addr: fmt.Sprintf("127.0.0.1:%d", portB), Priority: 100},
		},
	}
	token, err := encodeP2PTicket(badTicket)
	if err != nil {
		t.Fatalf("encodeP2PTicket failed: %v", err)
	}

	nodeA := NewQUICNode()
	defer nodeA.Close()

	if _, err := nodeA.ConnectP2P(token, 3000); err == nil {
		t.Fatalf("expected ConnectP2P to reject mismatched TLS fingerprint, but it succeeded!")
	} else if !strings.Contains(err.Error(), "fingerprint mismatch") {
		t.Fatalf("expected fingerprint mismatch error, got: %v", err)
	}
}

func TestP2PPunchFlow(t *testing.T) {
	nodeA := NewQUICNode()
	defer nodeA.Close()
	nodeB := NewQUICNode()
	defer nodeB.Close()

	portA, err := nodeA.StartServer(0)
	if err != nil {
		t.Fatalf("nodeA StartServer failed: %v", err)
	}
	portB, err := nodeB.StartServer(0)
	if err != nil {
		t.Fatalf("nodeB StartServer failed: %v", err)
	}

	tokenB, _ := encodeP2PTicket(P2PTicket{
		V:          1,
		DeviceID:   "peer-B",
		DeviceName: "NodeB",
		Platform:   "macos",
		CertFP:     nodeB.CertFingerprint(),
		NATType:    "cone",
		Port:       portB,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{{Type: "stun", Addr: fmt.Sprintf("127.0.0.1:%d", portB), Priority: 60}},
	})
	tokenA, _ := encodeP2PTicket(P2PTicket{
		V:          1,
		DeviceID:   "peer-A",
		DeviceName: "NodeA",
		Platform:   "ios",
		CertFP:     nodeA.CertFingerprint(),
		NATType:    "cone",
		Port:       portA,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{{Type: "stun", Addr: fmt.Sprintf("127.0.0.1:%d", portA), Priority: 60}},
	})

	var wg sync.WaitGroup
	var errA, errB error
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, errA = nodeA.PunchP2P(tokenB, 4000)
	}()
	go func() {
		defer wg.Done()
		_, errB = nodeB.PunchP2P(tokenA, 4000)
	}()
	wg.Wait()

	if errA != nil && errB != nil {
		t.Fatalf("bidirectional PunchP2P failed on both ends: errA=%v, errB=%v", errA, errB)
	}
}

func TestP2PAsymmetricInboundPunchHandoff(t *testing.T) {
	// Simulates Cone NAT (nodeB) + Symmetric 4G NAT (nodeA):
	// nodeB cannot dial nodeA's stale STUN port (198.51.100.77:55555),
	// so nodeA dials into nodeB's server; mutual TLS handoff makes BOTH sides succeed!
	nodeA := NewQUICNode()
	defer nodeA.Close()
	nodeB := NewQUICNode()
	defer nodeB.Close()

	if _, err := nodeA.StartServer(0); err != nil {
		t.Fatalf("nodeA StartServer failed: %v", err)
	}
	portB, err := nodeB.StartServer(0)
	if err != nil {
		t.Fatalf("nodeB StartServer failed: %v", err)
	}

	unreachableTicketA, _ := encodeP2PTicket(P2PTicket{
		V:          1,
		DeviceID:   "sym-phone",
		DeviceName: "4G-Phone",
		Platform:   "android",
		CertFP:     nodeA.CertFingerprint(),
		NATType:    "symmetric",
		Port:       55555,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{{Type: "stun", Addr: "198.51.100.77:55555", Priority: 60}},
	})

	tokenB, _ := encodeP2PTicket(P2PTicket{
		V:          1,
		DeviceID:   "cone-pc",
		DeviceName: "Home-PC",
		Platform:   "windows",
		CertFP:     nodeB.CertFingerprint(),
		NATType:    "cone",
		Port:       portB,
		CreatedAt:  time.Now().UnixMilli(),
		Candidates: []P2PCandidate{{Type: "stun", Addr: fmt.Sprintf("127.0.0.1:%d", portB), Priority: 60}},
	})

	var wg sync.WaitGroup
	var resBJSON string
	var errA, errB error

	wg.Add(1)
	go func() {
		defer wg.Done()
		resBJSON, errB = nodeB.PunchP2P(unreachableTicketA, 6000)
	}()

	time.Sleep(200 * time.Millisecond)
	_, errA = nodeA.ConnectP2P(tokenB, 4000)
	wg.Wait()

	if errA != nil {
		t.Fatalf("nodeA ConnectP2P failed: %v", errA)
	}
	if errB != nil {
		t.Fatalf("nodeB PunchP2P should have succeeded via mutual-TLS inbound handoff, got: %v", errB)
	}
	var resB P2PConnectResult
	if err := json.Unmarshal([]byte(resBJSON), &resB); err != nil || !resB.OK {
		t.Fatalf("unexpected nodeB result: %s (err=%v)", resBJSON, err)
	}
}

