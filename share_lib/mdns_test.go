package sharelib

import (
	"encoding/json"
	"net"
	"sync"
	"testing"
	"time"
)

func TestDNSPackUnpackRoundTrip(t *testing.T) {
	mgr := NewMDNSManager(&MDNSConfig{
		DeviceID:    "dev_test_01",
		DeviceName:  "测试手机 Pro",
		Platform:    "android",
		DeviceType:  "phone",
		Fingerprint: "ABCD-1234",
		Protocol:    "QUIC",
		Port:        4433,
		ServiceType: "_superlink._udp",
		LocalIP:     "192.168.10.25",
	})

	pkt, err := mgr.buildServiceResponsePacket(mgr.cfg, false)
	if err != nil {
		t.Fatalf("buildServiceResponsePacket failed: %v", err)
	}

	decoded, err := unpackDNSMessage(pkt)
	if err != nil {
		t.Fatalf("unpackDNSMessage failed: %v", err)
	}

	if decoded.Header.Flags != dnsFlagResponse {
		t.Fatalf("flags = 0x%x, want 0x%x", decoded.Header.Flags, dnsFlagResponse)
	}
	if len(decoded.Answers) != 1 || decoded.Answers[0].Type != dnsTypePTR {
		t.Fatalf("expected 1 PTR answer, got %+v", decoded.Answers)
	}
	if len(decoded.Additionals) != 3 {
		t.Fatalf("expected 3 additional records (SRV, TXT, A), got %d", len(decoded.Additionals))
	}

	var gotSRV, gotTXT, gotA bool
	for _, rr := range decoded.Additionals {
		switch rr.Type {
		case dnsTypeSRV:
			gotSRV = true
			if rr.SRVPort != 4433 {
				t.Fatalf("SRV port = %d, want 4433", rr.SRVPort)
			}
		case dnsTypeTXT:
			gotTXT = true
			kv := parseTXTMap(rr.TXT)
			if kv["id"] != "dev_test_01" {
				t.Fatalf("TXT id = %q, want dev_test_01", kv["id"])
			}
			if kv["name"] != "测试手机 Pro" {
				t.Fatalf("TXT name = %q, want 测试手机 Pro", kv["name"])
			}
			if kv["fingerprint"] != "ABCD-1234" {
				t.Fatalf("TXT fingerprint = %q, want ABCD-1234", kv["fingerprint"])
			}
		case dnsTypeA:
			gotA = true
			if !rr.IPv4.Equal(net.IPv4(192, 168, 10, 25)) {
				t.Fatalf("A record = %v, want 192.168.10.25", rr.IPv4)
			}
		}
	}

	if !gotSRV || !gotTXT || !gotA {
		t.Fatalf("missing record types: SRV=%v TXT=%v A=%v", gotSRV, gotTXT, gotA)
	}
}

func TestDNSCompressionPointerLoopSafety(t *testing.T) {
	// Malformed packet where name at offset 12 points to itself (0xC00C).
	malformed := []byte{
		0x00, 0x00, 0x00, 0x00,
		0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0xC0, 0x0C, 0x00, 0x0C, 0x00, 0x01,
	}
	if _, err := unpackDNSMessage(malformed); err == nil {
		t.Fatal("expected error for compression pointer loop, got nil")
	}
}

type mockMDNSListener struct {
	mu      sync.Mutex
	found   map[string]MDNSDevice
	lost    []string
	foundCh chan MDNSDevice
	lostCh  chan string
}

func newMockMDNSListener() *mockMDNSListener {
	return &mockMDNSListener{
		found:   make(map[string]MDNSDevice),
		foundCh: make(chan MDNSDevice, 16),
		lostCh:  make(chan string, 16),
	}
}

func (l *mockMDNSListener) OnDeviceFound(deviceJSON string) {
	var dev MDNSDevice
	if err := json.Unmarshal([]byte(deviceJSON), &dev); err != nil {
		return
	}
	l.mu.Lock()
	l.found[dev.ID] = dev
	l.mu.Unlock()
	select {
	case l.foundCh <- dev:
	default:
	}
}

func (l *mockMDNSListener) OnDeviceLost(deviceID string) {
	l.mu.Lock()
	l.lost = append(l.lost, deviceID)
	l.mu.Unlock()
	select {
	case l.lostCh <- deviceID:
	default:
	}
}

func (l *mockMDNSListener) OnError(code int, message string) {}

func TestMDNSProtocolDiscoveryAndGoodbye(t *testing.T) {
	const testSvc = "_superlink-ut._udp"

	advertiser := NewMDNSManager(&MDNSConfig{
		DeviceID:    "ut_adv_001",
		DeviceName:  "UT-Advertiser-节点",
		Platform:    "windows",
		DeviceType:  "desktop",
		Fingerprint: "99AA-BBCC",
		Protocol:    "QUIC",
		Port:        5443,
		ServiceType: testSvc,
		LocalIP:     "192.168.50.10",
	})

	browser := NewMDNSManager(&MDNSConfig{
		DeviceID:    "ut_browser_002",
		DeviceName:  "UT-Browser",
		Platform:    "android",
		DeviceType:  "phone",
		ServiceType: testSvc,
		LocalIP:     "192.168.50.20",
	})

	listener := newMockMDNSListener()
	browser.SetListener(listener)
	browser.mu.Lock()
	browser.discovering = true
	browser.mu.Unlock()

	// 1. Advertiser builds announcement -> browser receives it.
	annPkt, err := advertiser.buildServiceResponsePacket(advertiser.cfg, false)
	if err != nil {
		t.Fatalf("buildServiceResponsePacket failed: %v", err)
	}
	browser.handlePacket(annPkt, &net.UDPAddr{IP: net.IPv4(192, 168, 50, 10), Port: 5353})

	select {
	case dev := <-listener.foundCh:
		if dev.ID != "ut_adv_001" || dev.Name != "UT-Advertiser-节点" || dev.Port != 5443 || dev.IP != "192.168.50.10" || dev.Fingerprint != "99AA-BBCC" {
			t.Fatalf("unexpected discovered device: %+v", dev)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnDeviceFound callback")
	}

	// 2. Self-filtering: browser's own announcement should be ignored when IncludeSelf=false.
	selfPkt, err := browser.buildServiceResponsePacket(browser.cfg, false)
	if err != nil {
		t.Fatalf("buildServiceResponsePacket(self) failed: %v", err)
	}
	browser.handlePacket(selfPkt, &net.UDPAddr{IP: net.IPv4(192, 168, 50, 20), Port: 5353})

	var cached []MDNSDevice
	if err := json.Unmarshal([]byte(browser.GetDevicesJSON()), &cached); err != nil {
		t.Fatalf("GetDevicesJSON invalid JSON: %v", err)
	}
	if len(cached) != 1 || cached[0].ID != "ut_adv_001" {
		t.Fatalf("unexpected cached devices: %+v", cached)
	}

	// 3. Goodbye packet (TTL=0) -> triggers OnDeviceLost and removes from cache.
	byePkt, err := advertiser.buildServiceResponsePacket(advertiser.cfg, true)
	if err != nil {
		t.Fatalf("buildServiceResponsePacket(goodbye) failed: %v", err)
	}
	browser.handlePacket(byePkt, &net.UDPAddr{IP: net.IPv4(192, 168, 50, 10), Port: 5353})

	select {
	case lostID := <-listener.lostCh:
		if lostID != "ut_adv_001" {
			t.Fatalf("lostID = %q, want ut_adv_001", lostID)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnDeviceLost callback")
	}

	if got := browser.GetDevicesJSON(); got != "[]" {
		t.Fatalf("expected empty device cache after goodbye, got %s", got)
	}
}

func TestMDNSOfflineReapAndClear(t *testing.T) {
	mgr := NewMDNSManager(&MDNSConfig{
		DeviceID:    "reap_browser",
		ServiceType: "_superlink-ut._udp",
	})
	listener := newMockMDNSListener()
	mgr.SetListener(listener)

	// Inject a stale device seen 20s ago -> reapExpiredDevices should immediately evict it.
	mgr.mu.Lock()
	mgr.devices["stale_peer"] = &MDNSDevice{
		ID:         "stale_peer",
		Name:       "Disconnected Phone",
		IP:         "192.168.50.88",
		Port:       4433,
		LastSeenMs: time.Now().Add(-20 * time.Second).UnixMilli(),
		TTL:        30,
	}
	mgr.devices["fresh_peer"] = &MDNSDevice{
		ID:         "fresh_peer",
		Name:       "Active Phone",
		IP:         "192.168.50.89",
		Port:       4433,
		LastSeenMs: time.Now().UnixMilli(),
		TTL:        30,
	}
	mgr.mu.Unlock()

	mgr.reapExpiredDevices()

	select {
	case lostID := <-listener.lostCh:
		if lostID != "stale_peer" {
			t.Fatalf("lostID = %q, want stale_peer", lostID)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnDeviceLost for stale_peer")
	}

	// ClearDevices should immediately evict remaining fresh_peer (e.g. local Wi-Fi turned off).
	mgr.ClearDevices()
	select {
	case lostID := <-listener.lostCh:
		if lostID != "fresh_peer" {
			t.Fatalf("lostID = %q, want fresh_peer", lostID)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnDeviceLost for fresh_peer on ClearDevices")
	}
	if got := mgr.GetDevicesJSON(); got != "[]" {
		t.Fatalf("expected empty cache after ClearDevices, got %s", got)
	}
}

func TestMDNSLifecycleAndSockets(t *testing.T) {
	mgr := NewMDNSManager(&MDNSConfig{
		DeviceID:    "lifecycle_node_1",
		DeviceName:  "Lifecycle Test",
		Platform:    "windows",
		DeviceType:  "desktop",
		Port:        4433,
		ServiceType: "_superlink-ut._udp",
	})
	defer mgr.Close()

	if ip := mgr.GetLocalIP(); ip == "" {
		t.Fatal("GetLocalIP() returned empty string")
	}

	if err := mgr.StartAdvertise(); err != nil {
		t.Fatalf("StartAdvertise() failed: %v", err)
	}
	if !mgr.IsAdvertising() {
		t.Fatal("IsAdvertising() = false, want true")
	}

	if err := mgr.StartDiscovery(); err != nil {
		t.Fatalf("StartDiscovery() failed: %v", err)
	}
	if !mgr.IsDiscovering() {
		t.Fatal("IsDiscovering() = false, want true")
	}

	if err := mgr.TriggerQuery(); err != nil {
		t.Fatalf("TriggerQuery() failed: %v", err)
	}

	scanJSON, err := mgr.ScanOnce(400)
	if err != nil {
		t.Fatalf("ScanOnce() failed: %v", err)
	}
	var list []MDNSDevice
	if err := json.Unmarshal([]byte(scanJSON), &list); err != nil {
		t.Fatalf("ScanOnce() returned invalid JSON %q: %v", scanJSON, err)
	}

	mgr.StopAdvertise()
	if mgr.IsAdvertising() {
		t.Fatal("IsAdvertising() = true after StopAdvertise")
	}
	mgr.StopDiscovery()
	if mgr.IsDiscovering() {
		t.Fatal("IsDiscovering() = true after StopDiscovery")
	}
}
