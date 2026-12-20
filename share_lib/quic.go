package sharelib

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"share_lib/pb"
)

const (
	quicALPN = "superlink-quic-v1"

	// 1 MiB reusable chunk for zero-allocation saturating LAN throughput.
	quicSpeedChunkSize = 1024 * 1024
	// 7 MiB kernel UDP buffer target (OS clamps gracefully if lower).
	quicUDPBufferSize = 7 * 1024 * 1024
)

// QUICListener receives asynchronous server-side QUIC events.
type QUICListener interface {
	OnPeerConnected(remoteAddr string)
	OnMessage(remoteAddr string, message string)
	OnClipboardReceived(clipboardJSON string)
	OnFileReceived(fileJSON string)
	OnTransferProgress(progressJSON string)
	OnChatReceived(chatJSON string)
	OnError(code int, message string)
}

// QUICChatEvent is serialized to JSON and passed to QUICListener.OnChatReceived.
type QUICChatEvent struct {
	ID             string `json:"id"`
	RemoteAddr     string `json:"remoteAddr"`
	SenderID       string `json:"senderId"`
	SenderName     string `json:"senderName"`
	SenderPlatform string `json:"senderPlatform"`
	Content        string `json:"content"`
	ContentType    string `json:"contentType"`
	ReplyToID      string `json:"replyToId,omitempty"`
	ReplyPreview   string `json:"replyPreview,omitempty"`
	FileName       string `json:"fileName,omitempty"`
	FileSize       int64  `json:"fileSize,omitempty"`
	MimeType       string `json:"mimeType,omitempty"`
	TransferID     string `json:"transferId,omitempty"`
	TimestampMs    int64  `json:"timestampMs"`
}

// QUICChatResult is returned as JSON when SendChat completes.
type QUICChatResult struct {
	ID           string `json:"id"`
	OK           bool   `json:"ok"`
	ReceivedAtMs int64  `json:"receivedAtMs"`
}

// QUICClipboardEvent is serialized to JSON and passed to QUICListener.OnClipboardReceived.
type QUICClipboardEvent struct {
	ID          string `json:"id"`
	RemoteAddr  string `json:"remoteAddr"`
	SenderID    string `json:"senderId"`
	SenderName  string `json:"senderName"`
	Content     string `json:"content"`
	ContentType string `json:"contentType"`
	OpenURL     bool   `json:"openUrl"`
	AutoCopy    bool   `json:"autoCopy"`
	TimestampMs int64  `json:"timestampMs"`
}

// QUICFileReceivedEvent is serialized to JSON and passed to QUICListener.OnFileReceived.
type QUICFileReceivedEvent struct {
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
	TimestampMs     int64  `json:"timestampMs"`
}

// QUICSpeedListener receives real-time (~200ms) speed test or file transfer progress JSON updates.
type QUICSpeedListener interface {
	OnProgress(progressJSON string)
}

// QUICSpeedProgress is emitted periodically during RunSpeedTest or SendFile.
type QUICSpeedProgress struct {
	Target           string  `json:"target"`
	Phase            string  `json:"phase"` // "ping" | "upload" | "download" | "file" | "done"
	InstantMbps      float64 `json:"instantMbps"`
	InstantMBps      float64 `json:"instantMBps"`
	AvgMbps          float64 `json:"avgMbps"`
	AvgMBps          float64 `json:"avgMBps"`
	BytesTransferred int64   `json:"bytesTransferred"`
	ElapsedMs        int64   `json:"elapsedMs"`
	Progress         int     `json:"progress"` // 0..100
	RTTMs            float64 `json:"rttMs"`
}

// QUICSpeedResult is returned as JSON when RunSpeedTest completes.
type QUICSpeedResult struct {
	Target        string  `json:"target"`
	Direction     string  `json:"direction"`
	RTTMs         float64 `json:"rttMs"`
	UploadMbps    float64 `json:"uploadMbps"`
	UploadMBps    float64 `json:"uploadMBps"`
	UploadBytes   int64   `json:"uploadBytes"`
	DownloadMbps  float64 `json:"downloadMbps"`
	DownloadMBps  float64 `json:"downloadMBps"`
	DownloadBytes int64   `json:"downloadBytes"`
	Streams       int     `json:"streams"`
	DurationMs    int     `json:"durationMs"`
	TimestampMs   int64   `json:"timestampMs"`
}

// QUICFileResult is returned as JSON when SendFile completes.
type QUICFileResult struct {
	TransferID    string  `json:"transferId"`
	FileName      string  `json:"fileName"`
	FileSize      int64   `json:"fileSize"`
	ReceivedBytes int64   `json:"receivedBytes"`
	SHA256        string  `json:"sha256"`
	AvgMbps       float64 `json:"avgMbps"`
	AvgMBps       float64 `json:"avgMBps"`
	ElapsedMs     int64   `json:"elapsedMs"`
	OK            bool    `json:"ok"`
}

var (
	speedChunkPool = sync.Pool{
		New: func() any {
			buf := make([]byte, quicSpeedChunkSize)
			// Fill once with non-zero pattern to prevent trivial zero-page shortcuts.
			for i := range buf {
				buf[i] = byte(i*31 + 17)
			}
			return buf
		},
	}

	sinkBufPool = sync.Pool{
		New: func() any {
			return make([]byte, quicSpeedChunkSize)
		},
	}
)

// QUICNode manages both a high-performance QUIC server and a pooled QUIC client.
// Control frames are encoded with Protobuf (superlink.v1.ControlFrame); bulk data
// (speedtest blasts and file bodies) streams as raw zero-copy binary bytes.
type QUICNode struct {
	mu         sync.Mutex
	listener   QUICListener
	receiveDir string

	serverUDP       *net.UDPConn
	serverDemux     *p2pPacketConn
	serverTransport *quic.Transport
	serverListener  *quic.Listener
	serverCtx       context.Context
	serverCancel    context.CancelFunc
	serverPort      int
	serverRunning   bool

	certTLS         *tls.Config
	certFingerprint string

	p2pKeepaliveStop   chan struct{}
	upnpMapping        *upnpPortMapping
	pinnedFingerprints map[string]string
	p2pInboundWaiters  map[string]chan *quic.Conn
	p2pPunchCancel     context.CancelFunc

	conns           map[string]*quic.Conn
	activeCancels   map[string]context.CancelFunc
	inboundSessions map[string]*inboundFileSession
}

// NewQUICNode creates a new QUICNode instance.
func NewQUICNode() *QUICNode {
	return &QUICNode{
		pinnedFingerprints: make(map[string]string),
		p2pInboundWaiters:  make(map[string]chan *quic.Conn),
		conns:              make(map[string]*quic.Conn),
		activeCancels:      make(map[string]context.CancelFunc),
		inboundSessions:    make(map[string]*inboundFileSession),
	}
}

// SetListener registers a callback listener for incoming QUIC connections and messages.
func (n *QUICNode) SetListener(l QUICListener) {
	n.mu.Lock()
	n.listener = l
	n.mu.Unlock()
}

// SetReceiveDir configures the directory where incoming QUIC files are saved.
func (n *QUICNode) SetReceiveDir(dir string) {
	n.mu.Lock()
	n.receiveDir = strings.TrimSpace(dir)
	n.mu.Unlock()
}

// IsServerRunning reports whether the local QUIC server is listening.
func (n *QUICNode) IsServerRunning() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.serverRunning
}

// ServerPort returns the actual UDP port the QUIC server is bound to (0 if stopped).
func (n *QUICNode) ServerPort() int {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.serverPort
}

func highPerfQUICConfig() *quic.Config {
	return &quic.Config{
		HandshakeIdleTimeout:           5 * time.Second,
		MaxIdleTimeout:                 30 * time.Second,
		KeepAlivePeriod:                10 * time.Second,
		InitialPacketSize:              1200,
		DisablePathMTUDiscovery:        true, // Ensures <=1204B on-wire packets fit 5G/PPPoE/IPv6 1280 MTU & SLQ1 framing
		InitialStreamReceiveWindow:     8 * 1024 * 1024,
		MaxStreamReceiveWindow:         32 * 1024 * 1024,
		InitialConnectionReceiveWindow: 16 * 1024 * 1024,
		MaxConnectionReceiveWindow:     64 * 1024 * 1024,
		MaxIncomingStreams:             256,
		MaxIncomingUniStreams:          64,
	}
}

func generateSelfSignedTLSConfig() (*tls.Config, string, error) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, "", err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return nil, "", err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName: "superlink.local",
		},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(der)
	fp := hex.EncodeToString(sum[:])

	cert := tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  priv,
	}
	return &tls.Config{
		Certificates: []tls.Certificate{cert},
		ClientAuth:   tls.RequestClientCert, // Mutual TLS identity for P2P inbound hole-punch matching
		NextProtos:   []string{quicALPN},
		MinVersion:   tls.VersionTLS13,
	}, fp, nil
}

func (n *QUICNode) ensureCertLocked() (*tls.Config, string, error) {
	if n.certTLS != nil && n.certFingerprint != "" {
		return n.certTLS, n.certFingerprint, nil
	}
	cfg, fp, err := generateSelfSignedTLSConfig()
	if err != nil {
		return nil, "", err
	}
	n.certTLS = cfg
	n.certFingerprint = fp
	return cfg, fp, nil
}

// CertFingerprint returns the 64-char lowercase SHA-256 hex fingerprint of this node's TLS certificate.
func (n *QUICNode) CertFingerprint() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	_, fp, err := n.ensureCertLocked()
	if err != nil {
		return ""
	}
	return fp
}

func clientTLSConfig() *tls.Config {
	return clientTLSConfigWithPin("")
}

func clientTLSConfigWithPin(expectedFP string) *tls.Config {
	return clientTLSConfigWithPinAndSelf(expectedFP, nil)
}

func clientTLSConfigWithPinAndSelf(expectedFP string, selfCerts []tls.Certificate) *tls.Config {
	want := strings.ToLower(strings.TrimSpace(expectedFP))
	cfg := &tls.Config{
		Certificates:       selfCerts,
		InsecureSkipVerify: true, // Peer-to-peer self-signed certs; verified via SHA-256 pinning for P2P
		NextProtos:         []string{quicALPN},
		MinVersion:         tls.VersionTLS13,
	}
	if want != "" {
		cfg.VerifyPeerCertificate = func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return errors.New("peer presented no TLS certificate")
			}
			sum := sha256.Sum256(rawCerts[0])
			got := hex.EncodeToString(sum[:])
			if subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
				return fmt.Errorf("TLS certificate fingerprint mismatch: got %s, expected %s", got[:16], want[:16])
			}
			return nil
		}
	}
	return cfg
}

func peerCertFingerprint(conn *quic.Conn) string {
	if conn == nil {
		return ""
	}
	cs := conn.ConnectionState().TLS
	if len(cs.PeerCertificates) == 0 {
		return ""
	}
	sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
	return hex.EncodeToString(sum[:])
}

func normalizeRemoteAddrString(addr net.Addr) string {
	if addr == nil {
		return ""
	}
	if u, ok := addr.(*net.UDPAddr); ok && u != nil {
		return normalizeUDPAddr(u).String()
	}
	return addr.String()
}

func tuneUDPBuffers(conn *net.UDPConn) {
	if conn == nil {
		return
	}
	_ = conn.SetReadBuffer(quicUDPBufferSize)
	_ = conn.SetWriteBuffer(quicUDPBufferSize)
}

// StartServer starts listening for incoming QUIC connections on UDP :port (0 for random port).
// Returns the actual bound UDP port.
func (n *QUICNode) StartServer(port int) (int, error) {
	if port < 0 || port > 65535 {
		return 0, fmt.Errorf("invalid QUIC port: %d", port)
	}

	n.mu.Lock()
	if n.serverRunning {
		if port == 0 || n.serverPort == port {
			actual := n.serverPort
			n.mu.Unlock()
			return actual, nil
		}
		n.mu.Unlock()
		n.StopServer()
		n.mu.Lock()
	}

	tlsConf, fp, err := n.ensureCertLocked()
	if err != nil {
		n.mu.Unlock()
		return 0, err
	}

	// On Windows, binding dual-stack [::]:port can silently succeed even if another
	// process already owns 0.0.0.0:port (causing IPv4 replies to go to the other process).
	// Verify IPv4 port availability first when an explicit non-zero port is requested.
	if port > 0 {
		probeV4, probeErr := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: port})
		if probeErr != nil {
			n.mu.Unlock()
			return 0, fmt.Errorf("udp4 port %d already in use: %w", port, probeErr)
		}
		_ = probeV4.Close()
	}

	// Prefer dual-stack UDP socket ([::]:port, IPV6_V6ONLY=0) so the same local port
	// serves LAN IPv4, public IPv6, STUN, UPnP, and UDP hole-punching simultaneously.
	udpConn, err := net.ListenUDP("udp", &net.UDPAddr{Port: port})
	if err != nil {
		udpConn, err = net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: port})
		if err != nil {
			n.mu.Unlock()
			return 0, fmt.Errorf("listen udp :%d failed: %w", port, err)
		}
	}
	tuneUDPBuffers(udpConn)

	demux := newP2PPacketConn(udpConn, fp)
	tr := &quic.Transport{Conn: demux}

	ql, err := tr.Listen(tlsConf, highPerfQUICConfig())
	if err != nil {
		_ = tr.Close()
		_ = udpConn.Close()
		n.mu.Unlock()
		return 0, fmt.Errorf("quic.Listen failed: %w", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	actualPort := udpConn.LocalAddr().(*net.UDPAddr).Port

	n.serverUDP = udpConn
	n.serverDemux = demux
	n.serverTransport = tr
	n.serverListener = ql
	n.serverCtx = ctx
	n.serverCancel = cancel
	n.serverPort = actualPort
	n.serverRunning = true
	n.mu.Unlock()

	go n.acceptLoop(ctx, ql)
	return actualPort, nil
}

// StopServer stops the QUIC server if running.
func (n *QUICNode) StopServer() {
	n.StopP2PKeepalive()
	n.cleanupUPnPMapping()

	n.mu.Lock()
	if !n.serverRunning {
		n.mu.Unlock()
		return
	}
	cancel := n.serverCancel
	ql := n.serverListener
	tr := n.serverTransport
	udp := n.serverUDP
	n.serverCancel = nil
	n.serverListener = nil
	n.serverTransport = nil
	n.serverDemux = nil
	n.serverUDP = nil
	n.serverPort = 0
	n.serverRunning = false
	n.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if ql != nil {
		_ = ql.Close()
	}
	if tr != nil {
		_ = tr.Close()
	}
	if udp != nil {
		_ = udp.Close()
	}
}

// Close stops the server and closes all pooled client QUIC connections.
func (n *QUICNode) Close() {
	n.StopServer()

	n.mu.Lock()
	conns := n.conns
	n.conns = make(map[string]*quic.Conn)
	n.mu.Unlock()

	for _, c := range conns {
		_ = c.CloseWithError(0, "node closed")
	}
}

func (n *QUICNode) acceptLoop(ctx context.Context, ql *quic.Listener) {
	for {
		conn, err := ql.Accept(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			n.emitError(601, "quic accept error: "+err.Error())
			return
		}
		remote := normalizeRemoteAddrString(conn.RemoteAddr())
		peerFP := peerCertFingerprint(conn)
		var matchedWaiter chan *quic.Conn

		n.mu.Lock()
		// Register inbound connection in pool so replies back through NAT reuse this
		// already-open bidirectional QUIC connection without needing a reverse dial.
		if existing, ok := n.conns[remote]; !ok {
			n.conns[remote] = conn
		} else {
			select {
			case <-existing.Context().Done():
				n.conns[remote] = conn
			default:
			}
		}
		if peerFP != "" {
			if ch, ok := n.p2pInboundWaiters[peerFP]; ok {
				matchedWaiter = ch
				delete(n.p2pInboundWaiters, peerFP)
			}
		}
		l := n.listener
		n.mu.Unlock()

		if matchedWaiter != nil {
			select {
			case matchedWaiter <- conn:
			default:
			}
		}
		if l != nil {
			l.OnPeerConnected(remote)
		}
		go func(c *quic.Conn, rem string) {
			<-c.Context().Done()
			n.mu.Lock()
			if cur, ok := n.conns[rem]; ok && cur == c {
				delete(n.conns, rem)
			}
			n.mu.Unlock()
		}(conn, remote)
		go n.handleIncomingConn(ctx, conn)
	}
}

func (n *QUICNode) handleIncomingConn(ctx context.Context, conn *quic.Conn) {
	defer func() {
		_ = conn.CloseWithError(0, "done")
	}()
	remote := conn.RemoteAddr().String()

	for {
		stream, err := conn.AcceptStream(ctx)
		if err != nil {
			return
		}
		go n.handleIncomingStream(stream, remote)
	}
}

func (n *QUICNode) handleIncomingStream(stream *quic.Stream, remote string) {
	defer func() {
		_ = stream.Close()
	}()

	frame, err := readControlFrame(stream)
	if err != nil {
		return
	}

	switch frame.GetType() {
	case pb.FrameType_FRAME_TYPE_PING:
		ping := frame.GetPing()
		var clientTs int64
		if ping != nil {
			clientTs = ping.GetClientTimeNs()
		}
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_PONG,
			Payload: &pb.ControlFrame_Pong{
				Pong: &pb.PongPayload{
					ClientTimeNs: clientTs,
					ServerTimeNs: time.Now().UnixNano(),
				},
			},
		})

	case pb.FrameType_FRAME_TYPE_MESSAGE:
		msg := frame.GetMessage()
		if msg == nil {
			return
		}
		msgText := msg.GetContent()

		n.mu.Lock()
		l := n.listener
		n.mu.Unlock()
		if l != nil {
			l.OnMessage(remote, msgText)
		}

		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_MESSAGE_ACK,
			Payload: &pb.ControlFrame_MessageAck{
				MessageAck: &pb.MessageAckPayload{
					Id:      msg.GetId(),
					Ok:      true,
					AckText: "ACK: " + msgText,
				},
			},
		})

	case pb.FrameType_FRAME_TYPE_SPEED_UPLOAD_REQ:
		// Control frame already parsed; now drain raw binary stream at max speed.
		buf := sinkBufPool.Get().([]byte)
		defer sinkBufPool.Put(buf)

		start := time.Now()
		var total int64
		for {
			nr, err := stream.Read(buf)
			if nr > 0 {
				total += int64(nr)
			}
			if err != nil {
				break
			}
		}
		elapsedNs := time.Since(start).Nanoseconds()
		if elapsedNs <= 0 {
			elapsedNs = 1
		}

		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_SPEED_UPLOAD_RESP,
			Payload: &pb.ControlFrame_SpeedUploadResp{
				SpeedUploadResp: &pb.SpeedUploadResp{
					ReceivedBytes: total,
					ElapsedNs:     elapsedNs,
				},
			},
		})

	case pb.FrameType_FRAME_TYPE_SPEED_DOWNLOAD_REQ:
		req := frame.GetSpeedDownloadReq()
		durationMs := 3000
		var maxBytes int64
		if req != nil {
			durationMs = int(req.GetDurationMs())
			maxBytes = req.GetMaxBytes()
		}
		if durationMs <= 0 && maxBytes <= 0 {
			durationMs = 3000
		}
		if durationMs > 30000 {
			durationMs = 30000
		}

		// Respond directly with raw binary stream until deadline / maxBytes.
		chunk := speedChunkPool.Get().([]byte)
		defer speedChunkPool.Put(chunk)

		deadline := time.Now().Add(time.Duration(durationMs) * time.Millisecond)
		var sent int64
		for {
			if durationMs > 0 && time.Now().After(deadline) {
				break
			}
			toSend := chunk
			if maxBytes > 0 {
				rem := maxBytes - sent
				if rem <= 0 {
					break
				}
				if rem < int64(len(toSend)) {
					toSend = chunk[:rem]
				}
			}
			nw, err := stream.Write(toSend)
			sent += int64(nw)
			if err != nil {
				break
			}
		}

	case pb.FrameType_FRAME_TYPE_CLIPBOARD:
		clip := frame.GetClipboard()
		if clip == nil {
			return
		}
		ev := QUICClipboardEvent{
			ID:          clip.GetId(),
			RemoteAddr:  remote,
			SenderID:    clip.GetSenderId(),
			SenderName:  clip.GetSenderName(),
			Content:     clip.GetContent(),
			ContentType: clip.GetContentType(),
			OpenURL:     clip.GetOpenUrl(),
			AutoCopy:    clip.GetAutoCopy(),
			TimestampMs: clip.GetTimestampMs(),
		}
		if ev.TimestampMs == 0 {
			ev.TimestampMs = time.Now().UnixMilli()
		}

		n.mu.Lock()
		l := n.listener
		n.mu.Unlock()
		if l != nil {
			if raw, err := json.Marshal(ev); err == nil {
				l.OnClipboardReceived(string(raw))
			}
		}

		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_CLIPBOARD_ACK,
			Payload: &pb.ControlFrame_ClipboardAck{
				ClipboardAck: &pb.ClipboardAckPayload{
					Id: clip.GetId(),
					Ok: true,
				},
			},
		})

	case pb.FrameType_FRAME_TYPE_FILE_OFFER:
		n.handleIncomingFileOffer(stream, remote, frame.GetFileOffer())

	case pb.FrameType_FRAME_TYPE_FILE_CHUNK_REQ:
		n.handleIncomingFileChunk(stream, frame.GetFileChunkReq())

	case pb.FrameType_FRAME_TYPE_CHAT:
		chat := frame.GetChat()
		if chat == nil {
			return
		}
		nowMs := time.Now().UnixMilli()
		ts := chat.GetTimestampMs()
		if ts == 0 {
			ts = nowMs
		}
		ev := QUICChatEvent{
			ID:             chat.GetId(),
			RemoteAddr:     remote,
			SenderID:       chat.GetSenderId(),
			SenderName:     chat.GetSenderName(),
			SenderPlatform: chat.GetSenderPlatform(),
			Content:        chat.GetContent(),
			ContentType:    chat.GetContentType(),
			ReplyToID:      chat.GetReplyToId(),
			ReplyPreview:   chat.GetReplyPreview(),
			FileName:       chat.GetFileName(),
			FileSize:       chat.GetFileSize(),
			MimeType:       chat.GetMimeType(),
			TransferID:     chat.GetTransferId(),
			TimestampMs:    ts,
		}
		if ev.ContentType == "" {
			ev.ContentType = "text"
		}

		n.mu.Lock()
		l := n.listener
		n.mu.Unlock()
		if l != nil {
			if raw, err := json.Marshal(ev); err == nil {
				l.OnChatReceived(string(raw))
			}
		}

		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_CHAT_ACK,
			Payload: &pb.ControlFrame_ChatAck{
				ChatAck: &pb.ChatAckPayload{
					Id:           chat.GetId(),
					Ok:           true,
					ReceivedAtMs: nowMs,
				},
			},
		})
	}
}

func (n *QUICNode) getOrDialConn(ctx context.Context, addr string) (*quic.Conn, error) {
	target := strings.TrimSpace(addr)
	if target == "" {
		return nil, errors.New("target address must not be empty")
	}

	n.mu.Lock()
	if existing, ok := n.conns[target]; ok {
		select {
		case <-existing.Context().Done():
			delete(n.conns, target)
		default:
			n.mu.Unlock()
			return existing, nil
		}
	}
	sharedTr := n.serverTransport
	pinnedFP := n.pinnedFingerprints[target]
	n.mu.Unlock()

	remoteUDP, err := net.ResolveUDPAddr("udp", target)
	if err != nil {
		return nil, fmt.Errorf("resolve %s failed: %w", target, err)
	}

	tlsConf := clientTLSConfigWithPin(pinnedFP)
	var (
		conn       *quic.Conn
		ownedTr    *quic.Transport
		ownedUDP   *net.UDPConn
		dialTarget = remoteUDP
	)

	if sharedTr != nil {
		conn, err = sharedTr.Dial(ctx, dialTarget, tlsConf, highPerfQUICConfig())
	}
	// If no server transport is running or the server socket family doesn't match the target
	// (e.g. IPv4-only fallback server dialing IPv6), open an ephemeral socket.
	if sharedTr == nil || (err != nil && isAddrFamilyMismatch(err)) {
		network := "udp4"
		var localAddr *net.UDPAddr
		if remoteUDP.IP != nil && remoteUDP.IP.To4() == nil {
			network = "udp6"
			localAddr = &net.UDPAddr{IP: net.IPv6unspecified, Port: 0}
		} else {
			localAddr = &net.UDPAddr{IP: net.IPv4zero, Port: 0}
		}
		udpConn, uErr := net.ListenUDP(network, localAddr)
		if uErr != nil {
			if err != nil {
				return nil, fmt.Errorf("quic dial %s failed: %w", target, err)
			}
			return nil, uErr
		}
		tuneUDPBuffers(udpConn)
		tr := &quic.Transport{Conn: udpConn}
		conn, err = tr.Dial(ctx, dialTarget, tlsConf, highPerfQUICConfig())
		if err != nil {
			_ = tr.Close()
			_ = udpConn.Close()
			return nil, fmt.Errorf("quic dial %s failed: %w", target, err)
		}
		ownedTr = tr
		ownedUDP = udpConn
	} else if err != nil {
		return nil, fmt.Errorf("quic dial %s failed: %w", target, err)
	}

	n.registerOutboundConn(target, conn, ownedTr, ownedUDP)
	return conn, nil
}

func (n *QUICNode) registerOutboundConn(target string, conn *quic.Conn, ownedTr *quic.Transport, ownedUDP *net.UDPConn) {
	n.mu.Lock()
	if old, ok := n.conns[target]; ok && old != conn {
		_ = old.CloseWithError(0, "replaced")
	}
	n.conns[target] = conn
	n.mu.Unlock()

	// Accept reverse streams initiated by the peer on this bidirectional QUIC connection.
	go n.handleIncomingConn(conn.Context(), conn)

	go func() {
		<-conn.Context().Done()
		if ownedTr != nil {
			_ = ownedTr.Close()
		}
		if ownedUDP != nil {
			_ = ownedUDP.Close()
		}
		n.mu.Lock()
		if cur, ok := n.conns[target]; ok && cur == conn {
			delete(n.conns, target)
		}
		n.mu.Unlock()
	}()
}

func isAddrFamilyMismatch(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "address family") ||
		strings.Contains(msg, "incompatible") ||
		strings.Contains(msg, "invalid argument")
}

func (n *QUICNode) openStreamWithRetry(ctx context.Context, addr string) (*quic.Stream, *quic.Conn, error) {
	conn, err := n.getOrDialConn(ctx, addr)
	if err != nil {
		return nil, nil, err
	}
	stream, err := conn.OpenStreamSync(ctx)
	if err != nil {
		n.mu.Lock()
		delete(n.conns, strings.TrimSpace(addr))
		n.mu.Unlock()
		_ = conn.CloseWithError(0, "retry")

		conn, err = n.getOrDialConn(ctx, addr)
		if err != nil {
			return nil, nil, err
		}
		stream, err = conn.OpenStreamSync(ctx)
		if err != nil {
			return nil, nil, err
		}
	}
	return stream, conn, nil
}

// Ping measures QUIC round-trip latency (RTT) in milliseconds using Protobuf Ping/Pong frames.
func (n *QUICNode) Ping(addr string, timeoutMs int) (float64, error) {
	if timeoutMs <= 0 {
		timeoutMs = 3000
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	stream, _, err := n.openStreamWithRetry(ctx, addr)
	if err != nil {
		return 0, err
	}
	defer func() { _ = stream.Close() }()

	start := time.Now()
	if err := writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_PING,
		Payload: &pb.ControlFrame_Ping{
			Ping: &pb.PingPayload{
				ClientTimeNs: start.UnixNano(),
			},
		},
	}); err != nil {
		return 0, err
	}

	resp, err := readControlFrame(stream)
	if err != nil {
		return 0, err
	}
	if resp.GetType() != pb.FrameType_FRAME_TYPE_PONG {
		return 0, fmt.Errorf("unexpected ping response type: %v", resp.GetType())
	}

	rttMs := float64(time.Since(start).Microseconds()) / 1000.0
	return round2(rttMs), nil
}

// SendMessage sends a Protobuf MessagePayload over QUIC to addr ("ip:port") and returns the peer's ACK.
func (n *QUICNode) SendMessage(addr string, message string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	stream, _, err := n.openStreamWithRetry(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = stream.Close() }()

	msgID := fmt.Sprintf("msg-%d", time.Now().UnixNano())
	if err := writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_MESSAGE,
		Payload: &pb.ControlFrame_Message{
			Message: &pb.MessagePayload{
				Id:          msgID,
				Content:     message,
				ContentType: "text",
				TimestampMs: time.Now().UnixMilli(),
			},
		},
	}); err != nil {
		return "", err
	}

	resp, err := readControlFrame(stream)
	if err != nil {
		return "", err
	}
	if resp.GetType() != pb.FrameType_FRAME_TYPE_MESSAGE_ACK || resp.GetMessageAck() == nil {
		return "", fmt.Errorf("unexpected message response type: %v", resp.GetType())
	}
	return resp.GetMessageAck().GetAckText(), nil
}

// SendClipboard sends a Protobuf ClipboardPayload over QUIC (supports real-time sync and remote browser URL open).
func (n *QUICNode) SendClipboard(
	addr string,
	senderID string,
	senderName string,
	content string,
	contentType string,
	openURL bool,
	autoCopy bool,
) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	stream, _, err := n.openStreamWithRetry(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = stream.Close() }()

	clipID := fmt.Sprintf("clip-%d", time.Now().UnixNano())
	if strings.TrimSpace(contentType) == "" {
		contentType = "text"
	}

	if err := writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_CLIPBOARD,
		Payload: &pb.ControlFrame_Clipboard{
			Clipboard: &pb.ClipboardPayload{
				Id:          clipID,
				SenderId:    senderID,
				SenderName:  senderName,
				Content:     content,
				ContentType: contentType,
				OpenUrl:     openURL,
				AutoCopy:    autoCopy,
				TimestampMs: time.Now().UnixMilli(),
			},
		},
	}); err != nil {
		return "", err
	}

	resp, err := readControlFrame(stream)
	if err != nil {
		return "", err
	}
	ack := resp.GetClipboardAck()
	if resp.GetType() != pb.FrameType_FRAME_TYPE_CLIPBOARD_ACK || ack == nil {
		return "", fmt.Errorf("unexpected clipboard ack type: %v", resp.GetType())
	}
	if !ack.GetOk() {
		return "", errors.New(ack.GetError())
	}
	return ack.GetId(), nil
}

// SendChat sends a Protobuf ChatPayload over QUIC to addr ("ip:port") and returns a JSON QUICChatResult.
func (n *QUICNode) SendChat(
	addr string,
	msgID string,
	senderID string,
	senderName string,
	senderPlatform string,
	content string,
	contentType string,
	replyToID string,
	replyPreview string,
) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	stream, _, err := n.openStreamWithRetry(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = stream.Close() }()

	id := strings.TrimSpace(msgID)
	if id == "" {
		id = fmt.Sprintf("chat-%d", time.Now().UnixNano())
	}
	ct := strings.TrimSpace(contentType)
	if ct == "" {
		ct = "text"
	}

	if err := writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_CHAT,
		Payload: &pb.ControlFrame_Chat{
			Chat: &pb.ChatPayload{
				Id:             id,
				SenderId:       senderID,
				SenderName:     senderName,
				SenderPlatform: senderPlatform,
				Content:        content,
				ContentType:    ct,
				ReplyToId:      replyToID,
				ReplyPreview:   replyPreview,
				TimestampMs:    time.Now().UnixMilli(),
			},
		},
	}); err != nil {
		return "", err
	}

	resp, err := readControlFrame(stream)
	if err != nil {
		return "", err
	}
	ack := resp.GetChatAck()
	if resp.GetType() != pb.FrameType_FRAME_TYPE_CHAT_ACK || ack == nil {
		return "", fmt.Errorf("unexpected chat ack type: %v", resp.GetType())
	}
	if !ack.GetOk() {
		return "", errors.New(ack.GetError())
	}

	raw, err := json.Marshal(QUICChatResult{
		ID:           ack.GetId(),
		OK:           true,
		ReceivedAtMs: ack.GetReceivedAtMs(),
	})
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// RunSpeedTest runs a multi-stream high-performance QUIC speed test against addr ("ip:port").
// Control frames use Protobuf; data blasts stream as raw zero-copy 1 MiB binary chunks.
func (n *QUICNode) RunSpeedTest(addr string, direction string, durationMs int, streams int, listener QUICSpeedListener) (string, error) {
	dir := strings.ToLower(strings.TrimSpace(direction))
	if dir != "upload" && dir != "download" {
		dir = "both"
	}
	if durationMs <= 0 {
		durationMs = 3000
	}
	if durationMs < 500 {
		durationMs = 500
	}
	if durationMs > 15000 {
		durationMs = 15000
	}
	if streams <= 0 {
		streams = 4
	}
	if streams > 16 {
		streams = 16
	}

	emitSpeedProgress(listener, QUICSpeedProgress{
		Target:   addr,
		Phase:    "ping",
		Progress: 5,
	})
	rttMs, err := n.Ping(addr, 4000)
	if err != nil {
		return "", err
	}

	result := QUICSpeedResult{
		Target:      addr,
		Direction:   dir,
		RTTMs:       rttMs,
		Streams:     streams,
		DurationMs:  durationMs,
		TimestampMs: time.Now().UnixMilli(),
	}

	if dir == "both" || dir == "upload" {
		basePct, spanPct := 10, 45
		if dir == "upload" {
			basePct, spanPct = 10, 88
		}
		bytesSent, mbps, err := n.runUploadPhase(addr, durationMs, streams, rttMs, basePct, spanPct, listener)
		if err != nil {
			return "", err
		}
		result.UploadBytes = bytesSent
		result.UploadMbps = round2(mbps)
		result.UploadMBps = round2(mbps / 8.0)
	}

	if dir == "both" || dir == "download" {
		basePct, spanPct := 55, 43
		if dir == "download" {
			basePct, spanPct = 10, 88
		}
		bytesRecv, mbps, err := n.runDownloadPhase(addr, durationMs, streams, rttMs, basePct, spanPct, listener)
		if err != nil {
			return "", err
		}
		result.DownloadBytes = bytesRecv
		result.DownloadMbps = round2(mbps)
		result.DownloadMBps = round2(mbps / 8.0)
	}

	emitSpeedProgress(listener, QUICSpeedProgress{
		Target:           addr,
		Phase:            "done",
		AvgMbps:          maxFloat(result.DownloadMbps, result.UploadMbps),
		AvgMBps:          maxFloat(result.DownloadMBps, result.UploadMBps),
		BytesTransferred: result.UploadBytes + result.DownloadBytes,
		ElapsedMs:        int64(durationMs),
		Progress:         100,
		RTTMs:            rttMs,
	})

	raw, err := json.Marshal(result)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (n *QUICNode) runUploadPhase(
	addr string,
	durationMs int,
	streams int,
	rttMs float64,
	basePct int,
	spanPct int,
	listener QUICSpeedListener,
) (int64, float64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(durationMs+5000)*time.Millisecond)
	defer cancel()

	conn, err := n.getOrDialConn(ctx, addr)
	if err != nil {
		return 0, 0, err
	}

	var (
		totalBytes atomic.Int64
		firstErr   atomic.Value
		wg         sync.WaitGroup
	)

	start := time.Now()
	deadline := start.Add(time.Duration(durationMs) * time.Millisecond)

	stopProgress := make(chan struct{})
	go reportSpeedProgressLoop(stopProgress, addr, "upload", start, durationMs, rttMs, basePct, spanPct, &totalBytes, listener)

	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stream, err := conn.OpenStreamSync(ctx)
			if err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}
			defer func() { _ = stream.Close() }()

			// Send Protobuf SpeedUploadReq control frame.
			if err := writeControlFrame(stream, &pb.ControlFrame{
				Type: pb.FrameType_FRAME_TYPE_SPEED_UPLOAD_REQ,
				Payload: &pb.ControlFrame_SpeedUploadReq{
					SpeedUploadReq: &pb.SpeedUploadReq{
						ExpectedBytes: 0,
						ChunkSize:     quicSpeedChunkSize,
					},
				},
			}); err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}

			// Blast raw binary 1 MiB chunks until deadline.
			chunk := speedChunkPool.Get().([]byte)
			defer speedChunkPool.Put(chunk)

			for time.Now().Before(deadline) {
				nw, err := stream.Write(chunk)
				if nw > 0 {
					totalBytes.Add(int64(nw))
				}
				if err != nil {
					break
				}
			}
			// Signal EOF on write side and read Protobuf SpeedUploadResp summary.
			_ = stream.Close()
			_, _ = readControlFrame(stream)
		}()
	}

	wg.Wait()
	close(stopProgress)

	elapsedSec := time.Since(start).Seconds()
	if elapsedSec <= 0 {
		elapsedSec = 0.001
	}
	bytes := totalBytes.Load()
	if bytes == 0 {
		if v := firstErr.Load(); v != nil {
			return 0, 0, v.(error)
		}
	}
	mbps := (float64(bytes) * 8.0) / (elapsedSec * 1_000_000.0)
	return bytes, mbps, nil
}

func (n *QUICNode) runDownloadPhase(
	addr string,
	durationMs int,
	streams int,
	rttMs float64,
	basePct int,
	spanPct int,
	listener QUICSpeedListener,
) (int64, float64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(durationMs+5000)*time.Millisecond)
	defer cancel()

	conn, err := n.getOrDialConn(ctx, addr)
	if err != nil {
		return 0, 0, err
	}

	var (
		totalBytes atomic.Int64
		firstErr   atomic.Value
		wg         sync.WaitGroup
	)

	start := time.Now()
	stopProgress := make(chan struct{})
	go reportSpeedProgressLoop(stopProgress, addr, "download", start, durationMs, rttMs, basePct, spanPct, &totalBytes, listener)

	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stream, err := conn.OpenStreamSync(ctx)
			if err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}
			defer func() { _ = stream.Close() }()

			// Send Protobuf SpeedDownloadReq control frame.
			if err := writeControlFrame(stream, &pb.ControlFrame{
				Type: pb.FrameType_FRAME_TYPE_SPEED_DOWNLOAD_REQ,
				Payload: &pb.ControlFrame_SpeedDownloadReq{
					SpeedDownloadReq: &pb.SpeedDownloadReq{
						DurationMs: uint32(durationMs),
						MaxBytes:   0,
						ChunkSize:  quicSpeedChunkSize,
					},
				},
			}); err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}

			// Drain raw binary download stream at max speed.
			buf := sinkBufPool.Get().([]byte)
			defer sinkBufPool.Put(buf)

			for {
				nr, err := stream.Read(buf)
				if nr > 0 {
					totalBytes.Add(int64(nr))
				}
				if err != nil {
					break
				}
			}
		}()
	}

	wg.Wait()
	close(stopProgress)

	elapsedSec := time.Since(start).Seconds()
	if elapsedSec <= 0 {
		elapsedSec = 0.001
	}
	bytes := totalBytes.Load()
	if bytes == 0 {
		if v := firstErr.Load(); v != nil {
			return 0, 0, v.(error)
		}
	}
	mbps := (float64(bytes) * 8.0) / (elapsedSec * 1_000_000.0)
	return bytes, mbps, nil
}

func reportSpeedProgressLoop(
	stopCh <-chan struct{},
	target string,
	phase string,
	start time.Time,
	durationMs int,
	rttMs float64,
	basePct int,
	spanPct int,
	counter *atomic.Int64,
	listener QUICSpeedListener,
) {
	if listener == nil {
		return
	}
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()

	var lastBytes int64
	lastTime := start

	for {
		select {
		case <-stopCh:
			return
		case now := <-ticker.C:
			curBytes := counter.Load()
			deltaBytes := curBytes - lastBytes
			deltaSec := now.Sub(lastTime).Seconds()
			if deltaSec <= 0 {
				deltaSec = 0.001
			}
			elapsed := now.Sub(start)
			elapsedSec := elapsed.Seconds()
			if elapsedSec <= 0 {
				elapsedSec = 0.001
			}

			instMbps := (float64(deltaBytes) * 8.0) / (deltaSec * 1_000_000.0)
			avgMbps := (float64(curBytes) * 8.0) / (elapsedSec * 1_000_000.0)

			ratio := float64(elapsed.Milliseconds()) / float64(durationMs)
			if ratio > 1 {
				ratio = 1
			}
			pct := basePct + int(ratio*float64(spanPct))
			if pct > 99 {
				pct = 99
			}

			emitSpeedProgress(listener, QUICSpeedProgress{
				Target:           target,
				Phase:            phase,
				InstantMbps:      round2(instMbps),
				InstantMBps:      round2(instMbps / 8.0),
				AvgMbps:          round2(avgMbps),
				AvgMBps:          round2(avgMbps / 8.0),
				BytesTransferred: curBytes,
				ElapsedMs:        elapsed.Milliseconds(),
				Progress:         pct,
				RTTMs:            rttMs,
			})

			lastBytes = curBytes
			lastTime = now
		}
	}
}

func emitSpeedProgress(listener QUICSpeedListener, p QUICSpeedProgress) {
	if listener == nil {
		return
	}
	if raw, err := json.Marshal(p); err == nil {
		listener.OnProgress(string(raw))
	}
}

func (n *QUICNode) emitError(code int, msg string) {
	n.mu.Lock()
	l := n.listener
	n.mu.Unlock()
	if l != nil {
		l.OnError(code, msg)
	}
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}
