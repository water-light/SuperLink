package main

import (
	"encoding/json"
	"errors"
	"mime"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	sharelib "share_lib"
)

type SharelibErrorEvent struct {
	Code  int    `json:"code"`
	Error string `json:"error"`
}

type EchoResult struct {
	Echoed     string `json:"echoed"`
	ByteLength int    `json:"byteLength"`
	Endpoint   string `json:"endpoint"`
}

type HostInfo struct {
	Hostname   string `json:"hostname"`
	Platform   string `json:"platform"`
	DeviceType string `json:"deviceType"`
	LocalIP    string `json:"localIp"`
}

type MDNSStartOptions struct {
	DeviceID    string `json:"deviceId"`
	DeviceName  string `json:"deviceName"`
	Platform    string `json:"platform"`
	DeviceType  string `json:"deviceType"`
	Fingerprint string `json:"fingerprint"`
	Protocol    string `json:"protocol"`
	Port        int    `json:"port"`
	ServiceType string `json:"serviceType"`
	LocalIP     string `json:"localIp"`
	IncludeSelf bool   `json:"includeSelf"`
	Advertise   bool   `json:"advertise"`
	Discover    bool   `json:"discover"`
}

type MDNSUpdateConfigOptions struct {
	DeviceID     string `json:"deviceId"`
	DeviceName   string `json:"deviceName"`
	Platform     string `json:"platform"`
	DeviceType   string `json:"deviceType"`
	Fingerprint  string `json:"fingerprint"`
	Protocol     string `json:"protocol"`
	Port         int    `json:"port"`
	ServiceType  string `json:"serviceType"`
	LocalIP      string `json:"localIp"`
	IncludeSelf  bool   `json:"includeSelf"`
	Discoverable *bool  `json:"discoverable,omitempty"`
}

type MDNSScanOptions struct {
	DeviceID    string `json:"deviceId"`
	DeviceName  string `json:"deviceName"`
	Platform    string `json:"platform"`
	DeviceType  string `json:"deviceType"`
	Fingerprint string `json:"fingerprint"`
	Protocol    string `json:"protocol"`
	Port        int    `json:"port"`
	ServiceType string `json:"serviceType"`
	LocalIP     string `json:"localIp"`
	IncludeSelf bool   `json:"includeSelf"`
	TimeoutMs   int    `json:"timeoutMs"`
}

type MDNSStatusResult struct {
	LocalIP     string `json:"localIp"`
	Advertising bool   `json:"advertising"`
	Discovering bool   `json:"discovering"`
	ServiceType string `json:"serviceType"`
}

type MDNSScanResult struct {
	Devices []sharelib.MDNSDevice `json:"devices"`
	Count   int                   `json:"count"`
	LocalIP string                `json:"localIp"`
}

type MDNSDevicesResult struct {
	Devices     []sharelib.MDNSDevice `json:"devices"`
	LocalIP     string                `json:"localIp"`
	Advertising bool                  `json:"advertising"`
	Discovering bool                  `json:"discovering"`
}

type QUICStatusResult struct {
	Running bool `json:"running"`
	Port    int  `json:"port"`
}

type QUICPingResult struct {
	Addr  string  `json:"addr"`
	RTTMs float64 `json:"rttMs"`
}

type QUICMessageResult struct {
	Addr string `json:"addr"`
	Ack  string `json:"ack"`
}

type QUICIncomingMessage struct {
	RemoteAddr string `json:"remoteAddr"`
	Message    string `json:"message"`
}

type QUICSpeedTestOptions struct {
	Addr       string `json:"addr"`
	Direction  string `json:"direction"`
	DurationMs int    `json:"durationMs"`
	Streams    int    `json:"streams"`
}

type QUICSendClipboardOptions struct {
	Addr        string `json:"addr"`
	SenderID    string `json:"senderId"`
	SenderName  string `json:"senderName"`
	Content     string `json:"content"`
	ContentType string `json:"contentType"`
	OpenURL     bool   `json:"openUrl"`
	AutoCopy    bool   `json:"autoCopy"`
}

type QUICSendFileOptions struct {
	Addr            string `json:"addr"`
	TransferID      string `json:"transferId"`
	FilePath        string `json:"filePath"`
	MimeType        string `json:"mimeType"`
	SenderID        string `json:"senderId"`
	SenderName      string `json:"senderName"`
	SyncToClipboard bool   `json:"syncToClipboard"`
}

type PickedFileInfo struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	MimeType string `json:"mimeType"`
}

type DesktopClipboardEvent struct {
	ID              string `json:"id"`
	RemoteAddr      string `json:"remoteAddr"`
	SenderID        string `json:"senderId"`
	SenderName      string `json:"senderName"`
	Content         string `json:"content"`
	ContentType     string `json:"contentType"`
	OpenURL         bool   `json:"openUrl"`
	AutoCopy        bool   `json:"autoCopy"`
	CopiedToSystem  bool   `json:"copiedToSystem"`
	OpenedInBrowser bool   `json:"openedInBrowser"`
	TimestampMs     int64  `json:"timestampMs"`
}

type DesktopFileEvent struct {
	TransferID      string `json:"transferId"`
	RemoteAddr      string `json:"remoteAddr"`
	SenderID        string `json:"senderId"`
	SenderName      string `json:"senderName"`
	FileName        string `json:"fileName"`
	SavedPath       string `json:"savedPath"`
	FileSize        int64  `json:"fileSize"`
	MimeType        string `json:"mimeType"`
	SHA256          string `json:"sha256"`
	SyncToClipboard bool   `json:"syncToClipboard"`
	IsImage         bool   `json:"isImage"`
	CopiedToSystem  bool   `json:"copiedToSystem"`
	CopiedAsImage   bool   `json:"copiedAsImage"`
	PreviewDataURL  string `json:"previewDataUrl"`
	TimestampMs     int64  `json:"timestampMs"`
}

type SharelibService struct {
	mu          sync.Mutex
	app         *application.App
	client      *sharelib.Client
	mdnsManager *sharelib.MDNSManager
	quicNode    *sharelib.QUICNode

	clipAutoSync      bool
	clipWatchStopCh   chan struct{}
	lastSystemClipSeq uint32
	lastWrittenText   string
	suppressUntil     time.Time
}

func NewSharelibService() *SharelibService {
	return &SharelibService{}
}

func (s *SharelibService) setApp(app *application.App) {
	s.mu.Lock()
	s.app = app
	s.mu.Unlock()
}

func (s *SharelibService) emit(name string, data any) {
	s.mu.Lock()
	app := s.app
	s.mu.Unlock()
	if app != nil {
		app.Event.Emit(name, data)
	}
}

// ServiceShutdown is automatically invoked by Wails v3 when the app exits.
func (s *SharelibService) ServiceShutdown() error {
	s.mu.Lock()
	mgr := s.mdnsManager
	s.mdnsManager = nil
	qnode := s.quicNode
	s.quicNode = nil
	stopClip := s.clipWatchStopCh
	s.clipWatchStopCh = nil
	s.clipAutoSync = false
	s.mu.Unlock()

	if stopClip != nil {
		close(stopClip)
	}
	if mgr != nil {
		mgr.Close()
	}
	if qnode != nil {
		qnode.Close()
	}
	return nil
}

func (s *SharelibService) GetVersion() string {
	return sharelib.Version()
}

func (s *SharelibService) Greet(name string) string {
	return sharelib.Greet(name)
}

func (s *SharelibService) GetHostInfo() HostInfo {
	hostname, _ := os.Hostname()
	if strings.TrimSpace(hostname) == "" {
		hostname = "SuperLink Desktop"
	}

	platform := runtime.GOOS
	switch platform {
	case "darwin":
		platform = "macos"
	case "windows":
		platform = "windows"
	default:
		platform = "linux"
	}

	deviceType := "desktop"
	if platform == "macos" {
		deviceType = "laptop"
	}

	tmp := sharelib.NewMDNSManager(&sharelib.MDNSConfig{
		DeviceName: hostname,
		Platform:   platform,
		DeviceType: deviceType,
	})

	return HostInfo{
		Hostname:   hostname,
		Platform:   platform,
		DeviceType: deviceType,
		LocalIP:    tmp.GetLocalIP(),
	}
}

type desktopClientListener struct {
	svc *SharelibService
}

func (l *desktopClientListener) OnMessage(msg string) {
	l.svc.emit("sharelib:message", msg)
}

func (l *desktopClientListener) OnError(code int, message string) {
	l.svc.emit("sharelib:error", SharelibErrorEvent{Code: code, Error: message})
}

func (s *SharelibService) ConnectClient(endpoint string) (string, error) {
	ep := strings.TrimSpace(endpoint)
	if ep == "" {
		ep = "127.0.0.1:4433"
	}
	created := sharelib.NewClient(ep)
	created.SetListener(&desktopClientListener{svc: s})

	s.mu.Lock()
	s.client = created
	s.mu.Unlock()

	return created.Endpoint(), nil
}

func (s *SharelibService) Echo(text string, endpoint string) (EchoResult, error) {
	s.mu.Lock()
	c := s.client
	if c == nil {
		ep := strings.TrimSpace(endpoint)
		if ep == "" {
			ep = "127.0.0.1:4433"
		}
		c = sharelib.NewClient(ep)
		c.SetListener(&desktopClientListener{svc: s})
		s.client = c
	}
	s.mu.Unlock()

	out, err := c.Echo([]byte(text))
	if err != nil {
		return EchoResult{}, err
	}
	return EchoResult{
		Echoed:     string(out),
		ByteLength: len(out),
		Endpoint:   c.Endpoint(),
	}, nil
}

type desktopMDNSListener struct {
	svc *SharelibService
}

func (l *desktopMDNSListener) OnDeviceFound(deviceJSON string) {
	var dev sharelib.MDNSDevice
	if err := json.Unmarshal([]byte(deviceJSON), &dev); err != nil {
		return
	}
	l.svc.emit("mdns:device-found", dev)
}

func (l *desktopMDNSListener) OnDeviceLost(deviceID string) {
	l.svc.emit("mdns:device-lost", deviceID)
}

func (l *desktopMDNSListener) OnError(code int, message string) {
	l.svc.emit("mdns:error", SharelibErrorEvent{Code: code, Error: message})
}

func (s *SharelibService) getOrCreateMDNS(cfg *sharelib.MDNSConfig) *sharelib.MDNSManager {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mdnsManager == nil {
		mgr := sharelib.NewMDNSManager(cfg)
		mgr.SetListener(&desktopMDNSListener{svc: s})
		s.mdnsManager = mgr
	} else {
		s.mdnsManager.UpdateConfig(cfg)
	}
	return s.mdnsManager
}

func (s *SharelibService) MDNSStart(opts MDNSStartOptions) (MDNSStatusResult, error) {
	svcType := strings.TrimSpace(opts.ServiceType)
	if svcType == "" {
		svcType = sharelib.DefaultMDNSServiceType
	}
	cfg := &sharelib.MDNSConfig{
		DeviceID:    opts.DeviceID,
		DeviceName:  opts.DeviceName,
		Platform:    opts.Platform,
		DeviceType:  opts.DeviceType,
		Fingerprint: opts.Fingerprint,
		Protocol:    opts.Protocol,
		Port:        opts.Port,
		ServiceType: svcType,
		LocalIP:     opts.LocalIP,
		IncludeSelf: opts.IncludeSelf,
	}

	mgr := s.getOrCreateMDNS(cfg)
	if opts.Advertise {
		if err := mgr.StartAdvertise(); err != nil {
			return MDNSStatusResult{}, err
		}
	} else {
		mgr.StopAdvertise()
	}

	if opts.Discover {
		if err := mgr.StartDiscovery(); err != nil {
			return MDNSStatusResult{}, err
		}
	} else {
		mgr.StopDiscovery()
	}

	return MDNSStatusResult{
		LocalIP:     mgr.GetLocalIP(),
		Advertising: mgr.IsAdvertising(),
		Discovering: mgr.IsDiscovering(),
		ServiceType: svcType,
	}, nil
}

func (s *SharelibService) MDNSUpdateConfig(opts MDNSUpdateConfigOptions) (MDNSStatusResult, error) {
	svcType := strings.TrimSpace(opts.ServiceType)
	if svcType == "" {
		svcType = sharelib.DefaultMDNSServiceType
	}
	cfg := &sharelib.MDNSConfig{
		DeviceID:    opts.DeviceID,
		DeviceName:  opts.DeviceName,
		Platform:    opts.Platform,
		DeviceType:  opts.DeviceType,
		Fingerprint: opts.Fingerprint,
		Protocol:    opts.Protocol,
		Port:        opts.Port,
		ServiceType: svcType,
		LocalIP:     opts.LocalIP,
		IncludeSelf: opts.IncludeSelf,
	}

	mgr := s.getOrCreateMDNS(cfg)
	if opts.Discoverable != nil {
		if *opts.Discoverable {
			if err := mgr.StartAdvertise(); err != nil {
				return MDNSStatusResult{}, err
			}
		} else {
			mgr.StopAdvertise()
		}
	}

	return MDNSStatusResult{
		LocalIP:     mgr.GetLocalIP(),
		Advertising: mgr.IsAdvertising(),
		Discovering: mgr.IsDiscovering(),
		ServiceType: svcType,
	}, nil
}

func (s *SharelibService) MDNSScan(opts MDNSScanOptions) (MDNSScanResult, error) {
	timeoutMs := opts.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = 2500
	}
	cfg := &sharelib.MDNSConfig{
		DeviceID:    opts.DeviceID,
		DeviceName:  opts.DeviceName,
		Platform:    opts.Platform,
		DeviceType:  opts.DeviceType,
		Fingerprint: opts.Fingerprint,
		Protocol:    opts.Protocol,
		Port:        opts.Port,
		ServiceType: opts.ServiceType,
		LocalIP:     opts.LocalIP,
		IncludeSelf: opts.IncludeSelf,
	}

	mgr := s.getOrCreateMDNS(cfg)
	raw, err := mgr.ScanOnce(timeoutMs)
	if err != nil {
		return MDNSScanResult{}, err
	}

	devices := []sharelib.MDNSDevice{}
	if err := json.Unmarshal([]byte(raw), &devices); err != nil {
		return MDNSScanResult{}, err
	}

	return MDNSScanResult{
		Devices: devices,
		Count:   len(devices),
		LocalIP: mgr.GetLocalIP(),
	}, nil
}

func (s *SharelibService) MDNSTriggerQuery() error {
	s.mu.Lock()
	mgr := s.mdnsManager
	s.mu.Unlock()
	if mgr == nil {
		return errors.New("mDNS service is not started")
	}
	return mgr.TriggerQuery()
}

func (s *SharelibService) MDNSGetDevices() MDNSDevicesResult {
	s.mu.Lock()
	mgr := s.mdnsManager
	s.mu.Unlock()

	if mgr == nil {
		return MDNSDevicesResult{
			Devices:     []sharelib.MDNSDevice{},
			LocalIP:     s.GetHostInfo().LocalIP,
			Advertising: false,
			Discovering: false,
		}
	}

	devices := []sharelib.MDNSDevice{}
	_ = json.Unmarshal([]byte(mgr.GetDevicesJSON()), &devices)
	return MDNSDevicesResult{
		Devices:     devices,
		LocalIP:     mgr.GetLocalIP(),
		Advertising: mgr.IsAdvertising(),
		Discovering: mgr.IsDiscovering(),
	}
}

func (s *SharelibService) MDNSStop(stopAdvertise bool, stopDiscover bool) MDNSStatusResult {
	s.mu.Lock()
	mgr := s.mdnsManager
	s.mu.Unlock()

	if mgr == nil {
		return MDNSStatusResult{
			LocalIP:     s.GetHostInfo().LocalIP,
			Advertising: false,
			Discovering: false,
			ServiceType: sharelib.DefaultMDNSServiceType,
		}
	}

	if stopAdvertise {
		mgr.StopAdvertise()
	}
	if stopDiscover {
		mgr.StopDiscovery()
	}

	return MDNSStatusResult{
		LocalIP:     mgr.GetLocalIP(),
		Advertising: mgr.IsAdvertising(),
		Discovering: mgr.IsDiscovering(),
		ServiceType: sharelib.DefaultMDNSServiceType,
	}
}

type desktopQUICListener struct {
	svc *SharelibService
}

func (l *desktopQUICListener) OnPeerConnected(remoteAddr string) {
	l.svc.emit("quic:peer-connected", remoteAddr)
}

func (l *desktopQUICListener) OnMessage(remoteAddr string, message string) {
	l.svc.emit("quic:message", QUICIncomingMessage{
		RemoteAddr: remoteAddr,
		Message:    message,
	})
}

func (l *desktopQUICListener) OnClipboardReceived(clipboardJSON string) {
	var raw sharelib.QUICClipboardEvent
	if err := json.Unmarshal([]byte(clipboardJSON), &raw); err != nil {
		return
	}

	ev := DesktopClipboardEvent{
		ID:          raw.ID,
		RemoteAddr:  raw.RemoteAddr,
		SenderID:    raw.SenderID,
		SenderName:  raw.SenderName,
		Content:     raw.Content,
		ContentType: raw.ContentType,
		OpenURL:     raw.OpenURL,
		AutoCopy:    raw.AutoCopy,
		TimestampMs: raw.TimestampMs,
	}

	if ev.OpenURL && strings.TrimSpace(ev.Content) != "" {
		if err := openURLInBrowser(ev.Content); err == nil {
			ev.OpenedInBrowser = true
		}
	}

	l.svc.mu.Lock()
	autoSync := l.svc.clipAutoSync
	l.svc.mu.Unlock()

	if (ev.AutoCopy || autoSync) && strings.TrimSpace(ev.Content) != "" {
		if err := l.svc.writeSystemTextSuppressed(ev.Content); err == nil {
			ev.CopiedToSystem = true
		}
	}

	l.svc.emit("clipboard:received", ev)
}

func (l *desktopQUICListener) OnFileReceived(fileJSON string) {
	var raw sharelib.QUICFileReceivedEvent
	if err := json.Unmarshal([]byte(fileJSON), &raw); err != nil {
		return
	}

	ev := DesktopFileEvent{
		TransferID:      raw.TransferID,
		RemoteAddr:      raw.RemoteAddr,
		SenderID:        raw.SenderID,
		SenderName:      raw.SenderName,
		FileName:        raw.FileName,
		SavedPath:       raw.SavedPath,
		FileSize:        raw.FileSize,
		MimeType:        raw.MimeType,
		SHA256:          raw.SHA256,
		SyncToClipboard: raw.SyncToClipboard,
		IsImage:         raw.IsImage,
		TimestampMs:     raw.TimestampMs,
	}

	if ev.IsImage {
		ev.PreviewDataURL = buildImagePreviewDataURL(ev.SavedPath, ev.MimeType)
	}

	if ev.SyncToClipboard {
		if imgOK, fileOK, err := l.svc.writeSystemFileSuppressed(ev.SavedPath, ev.IsImage); err == nil && (imgOK || fileOK) {
			ev.CopiedToSystem = true
			ev.CopiedAsImage = imgOK
		}
	}

	l.svc.emit("clipboard:file-received", ev)
}

func (l *desktopQUICListener) OnTransferProgress(progressJSON string) {
	var p sharelib.QUICTransferProgress
	if err := json.Unmarshal([]byte(progressJSON), &p); err == nil {
		l.svc.emit("quic:transfer-progress", p)
	}
}

func (l *desktopQUICListener) OnChatReceived(chatJSON string) {
	var ev sharelib.QUICChatEvent
	if err := json.Unmarshal([]byte(chatJSON), &ev); err == nil {
		l.svc.emit("chat:received", ev)
	}
}

func (l *desktopQUICListener) OnError(code int, message string) {
	l.svc.emit("quic:error", SharelibErrorEvent{Code: code, Error: message})
}

type desktopSpeedListener struct {
	svc *SharelibService
}

func (l *desktopSpeedListener) OnProgress(progressJSON string) {
	var p sharelib.QUICSpeedProgress
	if err := json.Unmarshal([]byte(progressJSON), &p); err == nil {
		l.svc.emit("quic:speed-progress", p)
	}
}

func defaultReceiveDir() string {
	home, err := os.UserHomeDir()
	if err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, "Downloads", "SuperLink")
	}
	return filepath.Join(os.TempDir(), "SuperLink")
}

func (s *SharelibService) getOrCreateQUIC() *sharelib.QUICNode {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.quicNode == nil {
		node := sharelib.NewQUICNode()
		node.SetReceiveDir(defaultReceiveDir())
		node.SetListener(&desktopQUICListener{svc: s})
		s.quicNode = node
	}
	return s.quicNode
}

func (s *SharelibService) writeSystemTextSuppressed(text string) error {
	s.mu.Lock()
	s.lastWrittenText = text
	s.suppressUntil = time.Now().Add(1500 * time.Millisecond)
	s.mu.Unlock()

	err := writeSystemClipboardText(text)
	s.mu.Lock()
	s.lastSystemClipSeq = getClipboardSequenceNumber()
	s.mu.Unlock()
	return err
}

func (s *SharelibService) writeSystemFileSuppressed(filePath string, isImage bool) (bool, bool, error) {
	s.mu.Lock()
	s.suppressUntil = time.Now().Add(1500 * time.Millisecond)
	s.mu.Unlock()

	imgOK, fileOK, err := writeSystemClipboardFile(filePath, isImage)
	s.mu.Lock()
	s.lastSystemClipSeq = getClipboardSequenceNumber()
	s.mu.Unlock()
	return imgOK, fileOK, err
}

func (s *SharelibService) SetClipboardAutoSync(enabled bool) bool {
	s.mu.Lock()
	s.clipAutoSync = enabled
	if enabled {
		if s.clipWatchStopCh == nil {
			s.lastSystemClipSeq = getClipboardSequenceNumber()
			if curText, err := readSystemClipboardText(); err == nil {
				s.lastWrittenText = curText
			}
			stopCh := make(chan struct{})
			s.clipWatchStopCh = stopCh
			go s.watchSystemClipboardLoop(stopCh)
		}
	} else if s.clipWatchStopCh != nil {
		close(s.clipWatchStopCh)
		s.clipWatchStopCh = nil
	}
	s.mu.Unlock()
	return enabled
}

func (s *SharelibService) watchSystemClipboardLoop(stopCh <-chan struct{}) {
	ticker := time.NewTicker(350 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-stopCh:
			return
		case <-ticker.C:
			seq := getClipboardSequenceNumber()
			s.mu.Lock()
			if seq != 0 && seq == s.lastSystemClipSeq {
				s.mu.Unlock()
				continue
			}
			if time.Now().Before(s.suppressUntil) {
				s.lastSystemClipSeq = seq
				s.mu.Unlock()
				continue
			}
			lastText := s.lastWrittenText
			s.mu.Unlock()

			text, err := readSystemClipboardText()
			if err != nil {
				continue
			}
			trimmed := strings.TrimSpace(text)

			s.mu.Lock()
			s.lastSystemClipSeq = seq
			if trimmed == "" || trimmed == strings.TrimSpace(lastText) {
				s.mu.Unlock()
				continue
			}
			s.lastWrittenText = text
			s.mu.Unlock()

			s.emit("clipboard:local-changed", text)
		}
	}
}

func (s *SharelibService) ReadSystemClipboard() (string, error) {
	return readSystemClipboardText()
}

func (s *SharelibService) ReadSystemClipboardFiles() ([]PickedFileInfo, error) {
	paths, err := readSystemClipboardFiles()
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return []PickedFileInfo{}, nil
	}
	return s.InspectFiles(paths), nil
}

func (s *SharelibService) NotifyDesktopMessage(title string, body string, playSound bool, showSystemPopup bool) bool {
	notifyDesktopSystem(title, body, playSound, showSystemPopup)
	return true
}

func (s *SharelibService) WriteSystemClipboardText(text string) error {
	return s.writeSystemTextSuppressed(text)
}

func (s *SharelibService) WriteSystemClipboardFile(filePath string, isImage bool) (bool, error) {
	imgOK, fileOK, err := s.writeSystemFileSuppressed(filePath, isImage)
	return imgOK || fileOK, err
}

func (s *SharelibService) OpenURL(rawURL string) error {
	return openURLInBrowser(rawURL)
}

func (s *SharelibService) RevealFile(filePath string) error {
	return revealFileInExplorer(filePath)
}

func (s *SharelibService) OpenFile(filePath string) error {
	return openLocalFile(filePath)
}

func (s *SharelibService) QUICSendClipboard(opts QUICSendClipboardOptions) (string, error) {
	node := s.getOrCreateQUIC()
	return node.SendClipboard(
		opts.Addr,
		opts.SenderID,
		opts.SenderName,
		opts.Content,
		opts.ContentType,
		opts.OpenURL,
		opts.AutoCopy,
	)
}

func (s *SharelibService) QUICSendFile(opts QUICSendFileOptions) (sharelib.QUICFileResult, error) {
	node := s.getOrCreateQUIC()
	mimeType := strings.TrimSpace(opts.MimeType)
	if mimeType == "" {
		if detected := mime.TypeByExtension(filepath.Ext(opts.FilePath)); detected != "" {
			mimeType = detected
		} else {
			mimeType = "application/octet-stream"
		}
	}
	raw, err := node.SendFileWithID(
		opts.Addr,
		opts.TransferID,
		opts.FilePath,
		mimeType,
		opts.SenderID,
		opts.SenderName,
		opts.SyncToClipboard,
		nil,
	)
	if err != nil {
		return sharelib.QUICFileResult{}, err
	}
	var res sharelib.QUICFileResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.QUICFileResult{}, err
	}
	return res, nil
}

func (s *SharelibService) QUICCancelTransfer(transferID string) bool {
	s.mu.Lock()
	node := s.quicNode
	s.mu.Unlock()
	if node == nil || strings.TrimSpace(transferID) == "" {
		return false
	}
	return node.CancelTransfer(transferID)
}

func (s *SharelibService) GetReceiveDir() string {
	dir := defaultReceiveDir()
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

func (s *SharelibService) OpenReceiveDir() error {
	dir := s.GetReceiveDir()
	return openLocalFile(dir)
}

func (s *SharelibService) PickFiles(mode string) ([]PickedFileInfo, error) {
	s.mu.Lock()
	app := s.app
	s.mu.Unlock()
	if app == nil {
		return nil, errors.New("application not ready")
	}

	dlg := app.Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(false)

	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "media":
		dlg.SetTitle("选择要发送的图片或视频").
			AddFilter("图片与视频", "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp;*.mp4;*.mov;*.mkv;*.avi").
			AddFilter("所有文件", "*.*")
	default:
		dlg.SetTitle("选择要高速传输的文件").
			AddFilter("所有文件", "*.*")
	}

	paths, err := dlg.PromptForMultipleSelection()
	if err != nil {
		return []PickedFileInfo{}, nil
	}
	return s.InspectFiles(paths), nil
}

func (s *SharelibService) InspectFiles(paths []string) []PickedFileInfo {
	out := make([]PickedFileInfo, 0, len(paths))
	for _, p := range paths {
		cleaned := strings.TrimSpace(p)
		if cleaned == "" {
			continue
		}
		info, err := os.Stat(cleaned)
		if err != nil || info.IsDir() {
			continue
		}
		m := mime.TypeByExtension(filepath.Ext(cleaned))
		if m == "" {
			m = "application/octet-stream"
		}
		out = append(out, PickedFileInfo{
			Path:     cleaned,
			Name:     filepath.Base(cleaned),
			Size:     info.Size(),
			MimeType: m,
		})
	}
	return out
}

func (s *SharelibService) QUICStartServer(port int) (QUICStatusResult, error) {
	if port <= 0 {
		port = 4433
	}
	node := s.getOrCreateQUIC()
	bound, err := node.StartServer(port)
	if err != nil {
		return QUICStatusResult{}, err
	}
	return QUICStatusResult{
		Running: node.IsServerRunning(),
		Port:    bound,
	}, nil
}

func (s *SharelibService) QUICStopServer() QUICStatusResult {
	s.mu.Lock()
	node := s.quicNode
	s.mu.Unlock()
	if node != nil {
		node.StopServer()
	}
	return QUICStatusResult{
		Running: nullOrRunning(node),
		Port:    0,
	}
}

func nullOrRunning(node *sharelib.QUICNode) bool {
	return node != nil && node.IsServerRunning()
}

func (s *SharelibService) QUICStatus() QUICStatusResult {
	s.mu.Lock()
	node := s.quicNode
	s.mu.Unlock()
	if node == nil {
		return QUICStatusResult{Running: false, Port: 0}
	}
	return QUICStatusResult{
		Running: node.IsServerRunning(),
		Port:    node.ServerPort(),
	}
}

func (s *SharelibService) QUICPing(addr string, timeoutMs int) (QUICPingResult, error) {
	node := s.getOrCreateQUIC()
	rtt, err := node.Ping(addr, timeoutMs)
	if err != nil {
		return QUICPingResult{}, err
	}
	return QUICPingResult{
		Addr:  strings.TrimSpace(addr),
		RTTMs: rtt,
	}, nil
}

func (s *SharelibService) QUICSendMessage(addr string, message string) (QUICMessageResult, error) {
	node := s.getOrCreateQUIC()
	ack, err := node.SendMessage(addr, message)
	if err != nil {
		return QUICMessageResult{}, err
	}
	return QUICMessageResult{
		Addr: strings.TrimSpace(addr),
		Ack:  ack,
	}, nil
}

func (s *SharelibService) QUICSpeedTest(opts QUICSpeedTestOptions) (sharelib.QUICSpeedResult, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.RunSpeedTest(
		opts.Addr,
		opts.Direction,
		opts.DurationMs,
		opts.Streams,
		&desktopSpeedListener{svc: s},
	)
	if err != nil {
		return sharelib.QUICSpeedResult{}, err
	}
	var res sharelib.QUICSpeedResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.QUICSpeedResult{}, err
	}
	return res, nil
}

type QUICSendChatOptions struct {
	Addr           string `json:"addr"`
	MsgID          string `json:"msgId"`
	SenderID       string `json:"senderId"`
	SenderName     string `json:"senderName"`
	SenderPlatform string `json:"senderPlatform"`
	Content        string `json:"content"`
	ContentType    string `json:"contentType"`
	ReplyToID      string `json:"replyToId"`
	ReplyPreview   string `json:"replyPreview"`
}

func (s *SharelibService) QUICSendChat(opts QUICSendChatOptions) (sharelib.QUICChatResult, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.SendChat(
		opts.Addr,
		opts.MsgID,
		opts.SenderID,
		opts.SenderName,
		opts.SenderPlatform,
		opts.Content,
		opts.ContentType,
		opts.ReplyToID,
		opts.ReplyPreview,
	)
	if err != nil {
		return sharelib.QUICChatResult{}, err
	}
	var res sharelib.QUICChatResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.QUICChatResult{}, err
	}
	return res, nil
}

func (s *SharelibService) BuildImagePreview(filePath string, mimeType string) string {
	return buildImagePreviewDataURL(filePath, mimeType)
}

type P2PGatherOptions struct {
	DeviceID   string `json:"deviceId"`
	DeviceName string `json:"deviceName"`
	Platform   string `json:"platform"`
	TimeoutMs  int    `json:"timeoutMs"`
}

func (s *SharelibService) P2PCertFingerprint() string {
	node := s.getOrCreateQUIC()
	return node.CertFingerprint()
}

func (s *SharelibService) P2PGatherTicket(opts P2PGatherOptions) (sharelib.P2PGatherResult, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.GatherP2PTicket(opts.DeviceID, opts.DeviceName, opts.Platform, opts.TimeoutMs)
	if err != nil {
		return sharelib.P2PGatherResult{}, err
	}
	var res sharelib.P2PGatherResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.P2PGatherResult{}, err
	}
	return res, nil
}

func (s *SharelibService) P2PStopKeepalive() bool {
	s.mu.Lock()
	node := s.quicNode
	s.mu.Unlock()
	if node != nil {
		node.StopP2PKeepalive()
	}
	return true
}

func (s *SharelibService) P2PParseTicket(token string) (sharelib.P2PTicket, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.ParseP2PTicket(token)
	if err != nil {
		return sharelib.P2PTicket{}, err
	}
	var t sharelib.P2PTicket
	if err := json.Unmarshal([]byte(raw), &t); err != nil {
		return sharelib.P2PTicket{}, err
	}
	return t, nil
}

func (s *SharelibService) P2PConnect(remoteToken string, timeoutMs int) (sharelib.P2PConnectResult, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.ConnectP2P(remoteToken, timeoutMs)
	if err != nil {
		return sharelib.P2PConnectResult{}, err
	}
	var res sharelib.P2PConnectResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.P2PConnectResult{}, err
	}
	return res, nil
}

func (s *SharelibService) P2PPunch(remoteToken string, durationMs int) (sharelib.P2PConnectResult, error) {
	node := s.getOrCreateQUIC()
	raw, err := node.PunchP2P(remoteToken, durationMs)
	if err != nil {
		return sharelib.P2PConnectResult{}, err
	}
	var res sharelib.P2PConnectResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return sharelib.P2PConnectResult{}, err
	}
	return res, nil
}

func (s *SharelibService) P2PCancelPunch() bool {
	s.mu.Lock()
	node := s.quicNode
	s.mu.Unlock()
	if node == nil {
		return false
	}
	return node.CancelP2PPunch()
}
