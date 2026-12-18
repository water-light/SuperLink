package sharelib

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	DefaultMDNSServiceType  = "_superlink._udp"
	mdnsDomainLocal         = "local."
	defaultMDNSTTL          = uint32(30)
	defaultMDNSPTRTTL       = uint32(120)
	defaultAdvertisePeriod  = 10 * time.Second
	defaultQueryPeriod      = 6 * time.Second
	defaultReapPeriod       = 3 * time.Second
	defaultOfflineTimeoutMs = int64(15000)
)

// MDNSDevice represents a peer device discovered on the LAN via mDNS.
type MDNSDevice struct {
	ID          string `json:"id"`
	Instance    string `json:"instance"`
	Name        string `json:"name"`
	Host        string `json:"host"`
	IP          string `json:"ip"`
	Port        int    `json:"port"`
	Platform    string `json:"platform"`
	DeviceType  string `json:"deviceType"`
	Fingerprint string `json:"fingerprint"`
	Protocol    string `json:"protocol"`
	Version     string `json:"version"`
	ServiceType string `json:"serviceType"`
	LastSeenMs  int64  `json:"lastSeenMs"`
	TTL         int    `json:"ttl"`
}

// MDNSConfig configures local service advertisement and LAN discovery.
type MDNSConfig struct {
	DeviceID    string
	DeviceName  string
	Platform    string
	DeviceType  string
	Fingerprint string
	Protocol    string
	Port        int
	ServiceType string
	LocalIP     string
	IncludeSelf bool
}

// MDNSListener receives asynchronous discovery events on mobile platforms.
type MDNSListener interface {
	OnDeviceFound(deviceJSON string)
	OnDeviceLost(deviceID string)
	OnError(code int, message string)
}

// MDNSManager manages mDNS service advertisement (responder) and LAN discovery (browser).
type MDNSManager struct {
	mu          sync.Mutex
	cfg         MDNSConfig
	listener    MDNSListener
	sockets     *mdnsSocketSet
	netStopCh   chan struct{}
	advStopCh   chan struct{}
	discStopCh  chan struct{}
	advertising bool
	discovering bool
	devices     map[string]*MDNSDevice
	// Optional hook used by ScanOnce to collect devices during a one-shot scan.
	scanCollectors map[int]func(*MDNSDevice)
	nextCollector  int
}

// NewMDNSManager creates a new mDNS manager with the given configuration.
func NewMDNSManager(cfg *MDNSConfig) *MDNSManager {
	normalized := normalizeMDNSConfig(cfg)
	return &MDNSManager{
		cfg:            normalized,
		devices:        make(map[string]*MDNSDevice),
		scanCollectors: make(map[int]func(*MDNSDevice)),
	}
}

func normalizeMDNSConfig(cfg *MDNSConfig) MDNSConfig {
	var c MDNSConfig
	if cfg != nil {
		c = *cfg
	}
	c.DeviceID = strings.TrimSpace(c.DeviceID)
	if c.DeviceID == "" {
		c.DeviceID = fmt.Sprintf("node-%d", time.Now().UnixNano()%1000000)
	}
	c.DeviceName = strings.TrimSpace(c.DeviceName)
	if c.DeviceName == "" {
		if h, err := os.Hostname(); err == nil && strings.TrimSpace(h) != "" {
			c.DeviceName = strings.TrimSpace(h)
		} else {
			c.DeviceName = "SuperLink Device"
		}
	}
	c.Platform = strings.TrimSpace(c.Platform)
	if c.Platform == "" {
		c.Platform = "unknown"
	}
	c.DeviceType = strings.TrimSpace(c.DeviceType)
	if c.DeviceType == "" {
		c.DeviceType = "phone"
	}
	c.Protocol = strings.TrimSpace(c.Protocol)
	if c.Protocol == "" {
		c.Protocol = "QUIC"
	}
	if c.Port <= 0 || c.Port > 65535 {
		c.Port = 4433
	}
	c.ServiceType = normalizeServiceType(c.ServiceType)
	c.LocalIP = strings.TrimSpace(c.LocalIP)
	return c
}

func normalizeServiceType(st string) string {
	s := strings.TrimSpace(st)
	if s == "" {
		s = DefaultMDNSServiceType
	}
	s = strings.TrimSuffix(s, ".")
	s = strings.TrimSuffix(s, ".local")
	if !strings.HasPrefix(s, "_") {
		s = "_" + s
	}
	return s
}

func serviceFullName(serviceType string) string {
	return normalizeServiceType(serviceType) + "." + mdnsDomainLocal
}

// sanitizeDNSLabel makes a safe single DNS label (<= 63 bytes, no dots).
func sanitizeDNSLabel(s string, fallback string) string {
	cleaned := strings.ReplaceAll(strings.TrimSpace(s), ".", "-")
	cleaned = strings.ReplaceAll(cleaned, "\r", "")
	cleaned = strings.ReplaceAll(cleaned, "\n", "")
	if cleaned == "" {
		cleaned = fallback
	}
	// Truncate on UTF-8 rune boundaries so byte length <= 63.
	if len(cleaned) > 63 {
		var b strings.Builder
		for _, r := range cleaned {
			if b.Len()+len(string(r)) > 63 {
				break
			}
			b.WriteRune(r)
		}
		cleaned = b.String()
	}
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

func sanitizeHostLabel(deviceID string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(deviceID) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
		if b.Len() >= 48 {
			break
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "superlink-node"
	}
	return "sl-" + out
}

// SetListener registers a callback listener for mDNS events.
func (m *MDNSManager) SetListener(listener MDNSListener) {
	m.mu.Lock()
	m.listener = listener
	m.mu.Unlock()
}

// UpdateConfig updates the local device configuration. If advertising is active,
// it immediately broadcasts an updated mDNS announcement.
func (m *MDNSManager) UpdateConfig(cfg *MDNSConfig) {
	m.mu.Lock()
	m.cfg = normalizeMDNSConfig(cfg)
	shouldAnnounce := m.advertising && m.sockets != nil
	m.mu.Unlock()

	if shouldAnnounce {
		_ = m.sendAnnouncement(false)
	}
}

// GetLocalIP returns the resolved local LAN IPv4 address.
func (m *MDNSManager) GetLocalIP() string {
	m.mu.Lock()
	hint := m.cfg.LocalIP
	m.mu.Unlock()
	return resolveLocalIPv4(hint).String()
}

// IsAdvertising reports whether mDNS service advertising is active.
func (m *MDNSManager) IsAdvertising() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.advertising
}

// IsDiscovering reports whether continuous mDNS discovery is active.
func (m *MDNSManager) IsDiscovering() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.discovering
}

// StartAdvertise starts advertising this device over mDNS (224.0.0.251:5353).
func (m *MDNSManager) StartAdvertise() error {
	m.mu.Lock()
	if m.advertising {
		m.mu.Unlock()
		return nil
	}
	if err := m.ensureNetworkLocked(); err != nil {
		m.mu.Unlock()
		m.emitError(501, "failed to open mDNS sockets: "+err.Error())
		return err
	}
	stopCh := make(chan struct{})
	m.advStopCh = stopCh
	m.advertising = true
	m.mu.Unlock()

	go m.advertiseLoop(stopCh)
	return nil
}

// StopAdvertise sends a goodbye mDNS packet (TTL=0) and stops advertising.
func (m *MDNSManager) StopAdvertise() {
	m.mu.Lock()
	if !m.advertising {
		m.mu.Unlock()
		return
	}
	stopCh := m.advStopCh
	m.advStopCh = nil
	m.advertising = false
	m.mu.Unlock()

	if stopCh != nil {
		close(stopCh)
	}
	_ = m.sendAnnouncement(true)

	m.mu.Lock()
	m.maybeStopNetworkLocked()
	m.mu.Unlock()
}

// StartDiscovery starts continuous mDNS LAN device discovery.
func (m *MDNSManager) StartDiscovery() error {
	m.mu.Lock()
	if m.discovering {
		m.mu.Unlock()
		return nil
	}
	if err := m.ensureNetworkLocked(); err != nil {
		m.mu.Unlock()
		m.emitError(502, "failed to open mDNS sockets: "+err.Error())
		return err
	}
	stopCh := make(chan struct{})
	m.discStopCh = stopCh
	m.discovering = true
	m.mu.Unlock()

	go m.discoveryLoop(stopCh)
	return nil
}

// StopDiscovery stops continuous mDNS discovery.
func (m *MDNSManager) StopDiscovery() {
	m.mu.Lock()
	if !m.discovering {
		m.mu.Unlock()
		return
	}
	stopCh := m.discStopCh
	m.discStopCh = nil
	m.discovering = false
	m.mu.Unlock()

	if stopCh != nil {
		close(stopCh)
	}

	m.mu.Lock()
	m.maybeStopNetworkLocked()
	m.mu.Unlock()
}

// TriggerQuery sends an immediate mDNS PTR query packet to discover LAN peers.
func (m *MDNSManager) TriggerQuery() error {
	m.mu.Lock()
	hasSockets := m.sockets != nil
	m.mu.Unlock()

	if !hasSockets {
		return errors.New("mDNS discovery is not started")
	}
	return m.sendPTRQuery()
}

// ScanOnce runs an active mDNS scan for timeoutMs milliseconds and returns
// a JSON array string of discovered MDNSDevice entries that responded during this scan.
// Previously cached devices that do not respond are immediately marked lost (OnDeviceLost).
func (m *MDNSManager) ScanOnce(timeoutMs int) (string, error) {
	if timeoutMs < 300 {
		timeoutMs = 300
	}
	if timeoutMs > 15000 {
		timeoutMs = 15000
	}

	scanStartedMs := time.Now().UnixMilli()
	var (
		foundMu sync.Mutex
		found   = make(map[string]*MDNSDevice)
	)

	m.mu.Lock()
	if err := m.ensureNetworkLocked(); err != nil {
		m.mu.Unlock()
		return "[]", err
	}
	collectorID := m.nextCollector
	m.nextCollector++
	m.scanCollectors[collectorID] = func(dev *MDNSDevice) {
		foundMu.Lock()
		cp := *dev
		found[dev.ID] = &cp
		foundMu.Unlock()
	}
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		delete(m.scanCollectors, collectorID)
		m.maybeStopNetworkLocked()
		m.mu.Unlock()
	}()

	// Send initial query + follow-up query to cover UDP packet loss.
	_ = m.sendPTRQuery()

	firstWait := time.Duration(timeoutMs/3) * time.Millisecond
	remaining := time.Duration(timeoutMs)*time.Millisecond - firstWait
	if firstWait > 0 {
		time.Sleep(firstWait)
		_ = m.sendPTRQuery()
	}
	if remaining > 0 {
		time.Sleep(remaining)
	}

	foundMu.Lock()
	list := make([]MDNSDevice, 0, len(found))
	for _, d := range found {
		list = append(list, *d)
	}
	foundMu.Unlock()

	// Reconcile cached devices: any previously known device that did not answer
	// during this active scan is immediately evicted and reported via OnDeviceLost.
	var lostIDs []string
	m.mu.Lock()
	for id, dev := range m.devices {
		foundMu.Lock()
		_, responded := found[id]
		foundMu.Unlock()
		if !responded && dev.LastSeenMs < scanStartedMs {
			delete(m.devices, id)
			lostIDs = append(lostIDs, id)
		}
	}
	listener := m.listener
	m.mu.Unlock()

	if listener != nil {
		for _, id := range lostIDs {
			listener.OnDeviceLost(id)
		}
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].LastSeenMs != list[j].LastSeenMs {
			return list[i].LastSeenMs > list[j].LastSeenMs
		}
		return list[i].Name < list[j].Name
	})

	raw, err := json.Marshal(list)
	if err != nil {
		return "[]", err
	}
	return string(raw), nil
}

// ClearDevices immediately evicts all cached peers and emits OnDeviceLost for each.
// Useful when the local Wi-Fi / LAN interface disconnects.
func (m *MDNSManager) ClearDevices() {
	m.mu.Lock()
	lostIDs := make([]string, 0, len(m.devices))
	for id := range m.devices {
		lostIDs = append(lostIDs, id)
	}
	m.devices = make(map[string]*MDNSDevice)
	listener := m.listener
	m.mu.Unlock()

	if listener != nil {
		for _, id := range lostIDs {
			listener.OnDeviceLost(id)
		}
	}
}

// RefreshNetwork rebinds mDNS sockets after a network interface change (e.g. Wi-Fi reconnect)
// and immediately re-announces / re-queries if active.
func (m *MDNSManager) RefreshNetwork(localIP string) error {
	m.mu.Lock()
	if trimmed := strings.TrimSpace(localIP); trimmed != "" {
		m.cfg.LocalIP = trimmed
	}
	active := m.advertising || m.discovering || len(m.scanCollectors) > 0
	if !active {
		m.mu.Unlock()
		return nil
	}
	if m.netStopCh != nil {
		close(m.netStopCh)
		m.netStopCh = nil
	}
	if m.sockets != nil {
		m.sockets.close()
		m.sockets = nil
	}
	err := m.ensureNetworkLocked()
	adv := m.advertising
	disc := m.discovering
	m.mu.Unlock()

	if err != nil {
		return err
	}
	if adv {
		_ = m.sendAnnouncement(false)
	}
	if disc {
		_ = m.sendPTRQuery()
	}
	return nil
}

// GetDevicesJSON returns all currently known devices as a JSON array string.
func (m *MDNSManager) GetDevicesJSON() string {
	m.mu.Lock()
	list := make([]MDNSDevice, 0, len(m.devices))
	for _, d := range m.devices {
		list = append(list, *d)
	}
	m.mu.Unlock()

	sort.Slice(list, func(i, j int) bool {
		if list[i].LastSeenMs != list[j].LastSeenMs {
			return list[i].LastSeenMs > list[j].LastSeenMs
		}
		return list[i].Name < list[j].Name
	})

	raw, err := json.Marshal(list)
	if err != nil {
		return "[]"
	}
	return string(raw)
}

// Close stops both advertising and discovery and releases all UDP sockets.
func (m *MDNSManager) Close() {
	m.StopAdvertise()
	m.StopDiscovery()

	m.mu.Lock()
	if m.netStopCh != nil {
		close(m.netStopCh)
		m.netStopCh = nil
	}
	if m.sockets != nil {
		m.sockets.close()
		m.sockets = nil
	}
	m.mu.Unlock()
}

func (m *MDNSManager) ensureNetworkLocked() error {
	if m.sockets != nil {
		return nil
	}
	socks, err := openMDNSSockets(m.cfg.LocalIP)
	if err != nil {
		return err
	}
	stopCh := make(chan struct{})
	m.sockets = socks
	m.netStopCh = stopCh

	// Read from all multicast listeners (receives queries & multicast responses).
	for _, conn := range socks.listeners {
		go m.readLoop(conn, stopCh)
	}
	// Also read from sender sockets (receives unicast responses to our queries per RFC 6762 §5.5).
	for _, conn := range socks.senders {
		go m.readLoop(conn, stopCh)
	}
	return nil
}

func (m *MDNSManager) maybeStopNetworkLocked() {
	if m.advertising || m.discovering || len(m.scanCollectors) > 0 {
		return
	}
	if m.netStopCh != nil {
		close(m.netStopCh)
		m.netStopCh = nil
	}
	if m.sockets != nil {
		m.sockets.close()
		m.sockets = nil
	}
}

func (m *MDNSManager) advertiseLoop(stopCh chan struct{}) {
	// RFC 6762 initial announcement burst: immediate, +500ms, +1500ms, then periodic refresh.
	_ = m.sendAnnouncement(false)

	burst := []time.Duration{500 * time.Millisecond, 1500 * time.Millisecond}
	for _, d := range burst {
		select {
		case <-stopCh:
			return
		case <-time.After(d):
			_ = m.sendAnnouncement(false)
		}
	}

	ticker := time.NewTicker(defaultAdvertisePeriod)
	defer ticker.Stop()

	for {
		select {
		case <-stopCh:
			return
		case <-ticker.C:
			_ = m.sendAnnouncement(false)
		}
	}
}

func (m *MDNSManager) discoveryLoop(stopCh chan struct{}) {
	// Initial query burst for fast LAN discovery.
	_ = m.sendPTRQuery()

	burst := []time.Duration{600 * time.Millisecond, 1800 * time.Millisecond}
	for _, d := range burst {
		select {
		case <-stopCh:
			return
		case <-time.After(d):
			_ = m.sendPTRQuery()
		}
	}

	queryTicker := time.NewTicker(defaultQueryPeriod)
	reapTicker := time.NewTicker(defaultReapPeriod)
	defer queryTicker.Stop()
	defer reapTicker.Stop()

	for {
		select {
		case <-stopCh:
			return
		case <-queryTicker.C:
			_ = m.sendPTRQuery()
		case <-reapTicker.C:
			m.reapExpiredDevices()
		}
	}
}

func (m *MDNSManager) reapExpiredDevices() {
	nowMs := time.Now().UnixMilli()
	var lostIDs []string

	m.mu.Lock()
	for id, dev := range m.devices {
		maxAgeMs := defaultOfflineTimeoutMs
		if dev.TTL > 0 {
			ttlMs := int64(dev.TTL) * 1000
			if ttlMs < maxAgeMs {
				maxAgeMs = ttlMs
			}
		}
		if nowMs-dev.LastSeenMs > maxAgeMs {
			delete(m.devices, id)
			lostIDs = append(lostIDs, id)
		}
	}
	listener := m.listener
	m.mu.Unlock()

	if listener != nil {
		for _, id := range lostIDs {
			listener.OnDeviceLost(id)
		}
	}
}

func (m *MDNSManager) readLoop(conn *net.UDPConn, stopCh chan struct{}) {
	buf := make([]byte, 8192)
	for {
		n, src, err := conn.ReadFromUDP(buf)
		if err != nil {
			select {
			case <-stopCh:
				return
			default:
				// Socket closed or transient error.
				if errors.Is(err, net.ErrClosed) {
					return
				}
				continue
			}
		}
		if n < 12 {
			continue
		}
		pkt := make([]byte, n)
		copy(pkt, buf[:n])
		m.handlePacket(pkt, src)
	}
}

func (m *MDNSManager) handlePacket(raw []byte, src *net.UDPAddr) {
	msg, err := unpackDNSMessage(raw)
	if err != nil {
		return
	}

	isResponse := (msg.Header.Flags & 0x8000) != 0
	if !isResponse {
		m.handleQuery(msg, src)
		return
	}
	m.handleResponse(msg, src)
}

func (m *MDNSManager) handleQuery(msg *dnsMessage, src *net.UDPAddr) {
	m.mu.Lock()
	if !m.advertising {
		m.mu.Unlock()
		return
	}
	cfg := m.cfg
	m.mu.Unlock()

	svcName := strings.ToLower(serviceFullName(cfg.ServiceType))
	instLabel := sanitizeDNSLabel(cfg.DeviceID, "node")
	instFullName := strings.ToLower(instLabel + "." + svcName)
	hostFullName := strings.ToLower(sanitizeHostLabel(cfg.DeviceID) + "." + mdnsDomainLocal)

	matched := false
	wantUnicast := false
	for _, q := range msg.Questions {
		qName := strings.ToLower(normalizeDomainName(q.Name))
		if qName == svcName && (q.Type == dnsTypePTR || q.Type == dnsTypeANY) {
			matched = true
		} else if qName == instFullName && (q.Type == dnsTypeSRV || q.Type == dnsTypeTXT || q.Type == dnsTypeANY) {
			matched = true
		} else if qName == hostFullName && (q.Type == dnsTypeA || q.Type == dnsTypeANY) {
			matched = true
		}
		if (q.Class & dnsClassQU) != 0 {
			wantUnicast = true
		}
	}

	if !matched {
		return
	}

	pkt, err := m.buildServiceResponsePacket(cfg, false)
	if err != nil {
		return
	}

	// RFC 6762 §5.5: legacy unicast query from non-5353 port gets a direct unicast reply.
	if src != nil && (src.Port != mdnsPort || wantUnicast) {
		_ = m.sendPacketTo(pkt, src)
	}
	// Also multicast the response so all peers on the LAN update their caches.
	_ = m.sendPacketTo(pkt, mdnsGroupAddr)
}

func (m *MDNSManager) handleResponse(msg *dnsMessage, src *net.UDPAddr) {
	m.mu.Lock()
	if !m.discovering && len(m.scanCollectors) == 0 {
		m.mu.Unlock()
		return
	}
	cfg := m.cfg
	m.mu.Unlock()

	svcNameLower := strings.ToLower(serviceFullName(cfg.ServiceType))
	allRecords := make([]dnsResourceRecord, 0, len(msg.Answers)+len(msg.Additionals))
	allRecords = append(allRecords, msg.Answers...)
	allRecords = append(allRecords, msg.Additionals...)

	if len(allRecords) == 0 {
		return
	}

	// Group records by instance name and host name.
	ptrInstances := map[string]uint32{}
	srvByInst := map[string]dnsResourceRecord{}
	txtByInst := map[string]dnsResourceRecord{}
	ipByHost := map[string]net.IP{}

	for _, rr := range allRecords {
		nameLower := strings.ToLower(normalizeDomainName(rr.Name))
		switch rr.Type {
		case dnsTypePTR:
			if nameLower == svcNameLower && rr.PTRTarget != "" {
				ptrInstances[strings.ToLower(normalizeDomainName(rr.PTRTarget))] = rr.TTL
			}
		case dnsTypeSRV:
			if strings.HasSuffix(nameLower, "."+svcNameLower) {
				srvByInst[nameLower] = rr
			}
		case dnsTypeTXT:
			if strings.HasSuffix(nameLower, "."+svcNameLower) {
				txtByInst[nameLower] = rr
			}
		case dnsTypeA:
			if rr.IPv4 != nil {
				ipByHost[nameLower] = rr.IPv4
			}
		}
	}

	// Collect candidate instance names from PTR, SRV, and TXT records.
	instanceSet := map[string]bool{}
	for k := range ptrInstances {
		instanceSet[k] = true
	}
	for k := range srvByInst {
		instanceSet[k] = true
	}
	for k := range txtByInst {
		instanceSet[k] = true
	}

	nowMs := time.Now().UnixMilli()
	for instKey := range instanceSet {
		ptrTTL, hasPTR := ptrInstances[instKey]
		srvRR, hasSRV := srvByInst[instKey]
		txtRR, hasTXT := txtByInst[instKey]

		// Parse TXT key=value pairs.
		txtMap := parseTXTMap(txtRR.TXT)

		// Extract raw instance label before ".<serviceType>.local."
		instLabel := strings.TrimSuffix(instKey, "."+svcNameLower)
		instLabel = strings.TrimSuffix(instLabel, ".")

		deviceID := strings.TrimSpace(txtMap["id"])
		if deviceID == "" {
			deviceID = instLabel
		}
		if deviceID == "" {
			continue
		}

		// Filter out self unless IncludeSelf is enabled.
		if !cfg.IncludeSelf && deviceID == cfg.DeviceID {
			continue
		}

		// Check for mDNS goodbye packet (TTL == 0).
		if (hasPTR && ptrTTL == 0) || (hasSRV && srvRR.TTL == 0) {
			m.handleDeviceGoodbye(deviceID)
			continue
		}

		var ip net.IP
		var host string
		port := 4433
		ttl := int(defaultMDNSTTL)

		if hasSRV {
			port = int(srvRR.SRVPort)
			host = strings.TrimSuffix(srvRR.SRVTarget, ".")
			if srvRR.TTL > 0 {
				ttl = int(srvRR.TTL)
			}
			targetKey := strings.ToLower(normalizeDomainName(srvRR.SRVTarget))
			if foundIP, ok := ipByHost[targetKey]; ok {
				ip = foundIP
			}
		}

		if ip == nil {
			// Fallback to any A record in packet or UDP source IP.
			for _, candidate := range ipByHost {
				if isUsableLANIPv4(candidate) {
					ip = candidate
					break
				}
			}
		}
		if ip == nil && src != nil && src.IP != nil {
			if v4 := src.IP.To4(); v4 != nil {
				ip = v4
			}
		}
		if ip == nil {
			continue
		}

		if hasTXT && txtRR.TTL > 0 && ttl == 0 {
			ttl = int(txtRR.TTL)
		}

		name := strings.TrimSpace(txtMap["name"])
		if name == "" {
			name = instLabel
		}
		platform := strings.TrimSpace(txtMap["platform"])
		if platform == "" {
			platform = "linux"
		}
		deviceType := strings.TrimSpace(txtMap["deviceType"])
		if deviceType == "" {
			deviceType = "desktop"
		}
		protocol := strings.TrimSpace(txtMap["protocol"])
		if protocol == "" {
			protocol = "QUIC"
		}
		fingerprint := strings.TrimSpace(txtMap["fingerprint"])
		ver := strings.TrimSpace(txtMap["ver"])

		dev := &MDNSDevice{
			ID:          deviceID,
			Instance:    instLabel,
			Name:        name,
			Host:        host,
			IP:          ip.String(),
			Port:        port,
			Platform:    platform,
			DeviceType:  deviceType,
			Fingerprint: fingerprint,
			Protocol:    protocol,
			Version:     ver,
			ServiceType: cfg.ServiceType,
			LastSeenMs:  nowMs,
			TTL:         ttl,
		}

		m.recordDiscoveredDevice(dev)
	}
}

func (m *MDNSManager) recordDiscoveredDevice(dev *MDNSDevice) {
	m.mu.Lock()
	cp := *dev
	m.devices[dev.ID] = &cp
	listener := m.listener
	collectors := make([]func(*MDNSDevice), 0, len(m.scanCollectors))
	for _, fn := range m.scanCollectors {
		collectors = append(collectors, fn)
	}
	m.mu.Unlock()

	for _, fn := range collectors {
		fn(dev)
	}

	if listener != nil {
		if raw, err := json.Marshal(dev); err == nil {
			listener.OnDeviceFound(string(raw))
		}
	}
}

func (m *MDNSManager) handleDeviceGoodbye(deviceID string) {
	m.mu.Lock()
	_, existed := m.devices[deviceID]
	if existed {
		delete(m.devices, deviceID)
	}
	listener := m.listener
	m.mu.Unlock()

	if existed && listener != nil {
		listener.OnDeviceLost(deviceID)
	}
}

func parseTXTMap(entries []string) map[string]string {
	out := make(map[string]string, len(entries))
	for _, entry := range entries {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 {
			continue
		}
		k := strings.TrimSpace(entry[:idx])
		v := entry[idx+1:]
		out[k] = v
	}
	return out
}

func (m *MDNSManager) sendPTRQuery() error {
	m.mu.Lock()
	svcName := serviceFullName(m.cfg.ServiceType)
	m.mu.Unlock()

	msg := &dnsMessage{
		Header: dnsHeader{
			ID:    0,
			Flags: 0x0000,
		},
		Questions: []dnsQuestion{
			{
				Name:  svcName,
				Type:  dnsTypePTR,
				Class: dnsClassIN,
			},
		},
	}

	pkt, err := packDNSMessage(msg)
	if err != nil {
		return err
	}
	return m.sendPacketTo(pkt, mdnsGroupAddr)
}

func (m *MDNSManager) sendAnnouncement(goodbye bool) error {
	m.mu.Lock()
	cfg := m.cfg
	m.mu.Unlock()

	pkt, err := m.buildServiceResponsePacket(cfg, goodbye)
	if err != nil {
		return err
	}
	return m.sendPacketTo(pkt, mdnsGroupAddr)
}

func (m *MDNSManager) buildServiceResponsePacket(cfg MDNSConfig, goodbye bool) ([]byte, error) {
	svcName := serviceFullName(cfg.ServiceType)
	instLabel := sanitizeDNSLabel(cfg.DeviceID, "node")
	instFullName := instLabel + "." + svcName
	hostFullName := sanitizeHostLabel(cfg.DeviceID) + "." + mdnsDomainLocal

	localIP := resolveLocalIPv4(cfg.LocalIP)

	ptrTTL := defaultMDNSPTRTTL
	recTTL := defaultMDNSTTL
	if goodbye {
		ptrTTL = 0
		recTTL = 0
	}

	ptrRData, err := encodePTRRData(instFullName)
	if err != nil {
		return nil, err
	}
	srvRData, err := encodeSRVRData(0, 0, uint16(cfg.Port), hostFullName)
	if err != nil {
		return nil, err
	}

	txtEntries := []string{
		"id=" + cfg.DeviceID,
		"name=" + cfg.DeviceName,
		"platform=" + cfg.Platform,
		"deviceType=" + cfg.DeviceType,
		"protocol=" + cfg.Protocol,
		"ver=" + version,
	}
	if cfg.Fingerprint != "" {
		txtEntries = append(txtEntries, "fingerprint="+cfg.Fingerprint)
	}
	txtRData := encodeTXTRData(txtEntries)

	msg := &dnsMessage{
		Header: dnsHeader{
			ID:    0,
			Flags: dnsFlagResponse,
		},
		Answers: []dnsResourceRecord{
			{
				Name:       svcName,
				Type:       dnsTypePTR,
				Class:      dnsClassIN,
				CacheFlush: false,
				TTL:        ptrTTL,
				RData:      ptrRData,
			},
		},
		Additionals: []dnsResourceRecord{
			{
				Name:       instFullName,
				Type:       dnsTypeSRV,
				Class:      dnsClassIN,
				CacheFlush: true,
				TTL:        recTTL,
				RData:      srvRData,
			},
			{
				Name:       instFullName,
				Type:       dnsTypeTXT,
				Class:      dnsClassIN,
				CacheFlush: true,
				TTL:        recTTL,
				RData:      txtRData,
			},
			{
				Name:       hostFullName,
				Type:       dnsTypeA,
				Class:      dnsClassIN,
				CacheFlush: true,
				TTL:        recTTL,
				RData:      localIP.To4(),
			},
		},
	}

	return packDNSMessage(msg)
}

func (m *MDNSManager) sendPacketTo(pkt []byte, dst *net.UDPAddr) error {
	m.mu.Lock()
	var senders []*net.UDPConn
	if m.sockets != nil {
		senders = append(senders, m.sockets.senders...)
	}
	m.mu.Unlock()

	if len(senders) == 0 {
		return errors.New("no active mDNS sender sockets")
	}

	var lastErr error
	sentAny := false
	for _, sc := range senders {
		if _, err := sc.WriteToUDP(pkt, dst); err != nil {
			lastErr = err
		} else {
			sentAny = true
		}
	}
	if !sentAny && lastErr != nil {
		return lastErr
	}
	return nil
}

func (m *MDNSManager) emitError(code int, message string) {
	m.mu.Lock()
	listener := m.listener
	m.mu.Unlock()
	if listener != nil {
		listener.OnError(code, message)
	}
}

