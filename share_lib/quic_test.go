package sharelib

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

type mockQUICListener struct {
	mu       sync.Mutex
	peers    []string
	msgs     []string
	clips    []QUICClipboardEvent
	chats    []QUICChatEvent
	files    []QUICFileReceivedEvent
	progress []QUICTransferProgress
	lastErr  string
}

func (l *mockQUICListener) OnPeerConnected(remoteAddr string) {
	l.mu.Lock()
	l.peers = append(l.peers, remoteAddr)
	l.mu.Unlock()
}

func (l *mockQUICListener) OnMessage(remoteAddr string, message string) {
	l.mu.Lock()
	l.msgs = append(l.msgs, message)
	l.mu.Unlock()
}

func (l *mockQUICListener) OnClipboardReceived(clipboardJSON string) {
	var ev QUICClipboardEvent
	if err := json.Unmarshal([]byte(clipboardJSON), &ev); err == nil {
		l.mu.Lock()
		l.clips = append(l.clips, ev)
		l.mu.Unlock()
	}
}

func (l *mockQUICListener) OnFileReceived(fileJSON string) {
	var ev QUICFileReceivedEvent
	if err := json.Unmarshal([]byte(fileJSON), &ev); err == nil {
		l.mu.Lock()
		l.files = append(l.files, ev)
		l.mu.Unlock()
	}
}

func (l *mockQUICListener) OnTransferProgress(progressJSON string) {
	var p QUICTransferProgress
	if err := json.Unmarshal([]byte(progressJSON), &p); err == nil {
		l.mu.Lock()
		l.progress = append(l.progress, p)
		l.mu.Unlock()
	}
}

func (l *mockQUICListener) OnChatReceived(chatJSON string) {
	var ev QUICChatEvent
	if err := json.Unmarshal([]byte(chatJSON), &ev); err == nil {
		l.mu.Lock()
		l.chats = append(l.chats, ev)
		l.mu.Unlock()
	}
}

func (l *mockQUICListener) OnError(code int, message string) {
	l.mu.Lock()
	l.lastErr = message
	l.mu.Unlock()
}

type mockSpeedListener struct {
	mu       sync.Mutex
	updates  []QUICSpeedProgress
}

func (l *mockSpeedListener) OnProgress(progressJSON string) {
	var p QUICSpeedProgress
	if err := json.Unmarshal([]byte(progressJSON), &p); err == nil {
		l.mu.Lock()
		l.updates = append(l.updates, p)
		l.mu.Unlock()
	}
}

func TestQUICPingMessageAndSpeedTest(t *testing.T) {
	server := NewQUICNode()
	defer server.Close()

	srvListener := &mockQUICListener{}
	server.SetListener(srvListener)

	port, err := server.StartServer(0)
	if err != nil {
		t.Fatalf("StartServer(0) failed: %v", err)
	}
	if port <= 0 || !server.IsServerRunning() {
		t.Fatalf("unexpected server state: running=%v port=%d", server.IsServerRunning(), port)
	}

	addr := fmt.Sprintf("127.0.0.1:%d", port)
	client := NewQUICNode()
	defer client.Close()

	// 1. Ping
	rtt, err := client.Ping(addr, 3000)
	if err != nil {
		t.Fatalf("Ping() failed: %v", err)
	}
	if rtt < 0 || rtt > 1000 {
		t.Fatalf("unexpected RTT: %.2f ms", rtt)
	}

	// 2. SendMessage
	ack, err := client.SendMessage(addr, "hello quic superlink")
	if err != nil {
		t.Fatalf("SendMessage() failed: %v", err)
	}
	if ack != "ACK: hello quic superlink" {
		t.Fatalf("SendMessage() ack = %q, want %q", ack, "ACK: hello quic superlink")
	}

	srvListener.mu.Lock()
	msgCount := len(srvListener.msgs)
	srvListener.mu.Unlock()
	if msgCount == 0 {
		t.Fatal("server OnMessage callback was not invoked")
	}

	// 3. Multi-stream SpeedTest (both upload & download)
	speedListener := &mockSpeedListener{}
	resJSON, err := client.RunSpeedTest(addr, "both", 600, 4, speedListener)
	if err != nil {
		t.Fatalf("RunSpeedTest() failed: %v", err)
	}

	var res QUICSpeedResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatalf("invalid speed result JSON: %v", err)
	}
	if res.UploadBytes <= 0 || res.UploadMbps <= 0 {
		t.Fatalf("expected positive upload throughput, got %+v", res)
	}
	if res.DownloadBytes <= 0 || res.DownloadMbps <= 0 {
		t.Fatalf("expected positive download throughput, got %+v", res)
	}

	speedListener.mu.Lock()
	progressCount := len(speedListener.updates)
	speedListener.mu.Unlock()
	if progressCount < 2 {
		t.Fatalf("expected progress callbacks, got %d", progressCount)
	}

	t.Logf("QUIC loopback speedtest: RTT=%.2fms | Upload=%.2f Mbps (%.2f MB/s) | Download=%.2f Mbps (%.2f MB/s) | progress events=%d",
		res.RTTMs, res.UploadMbps, res.UploadMBps, res.DownloadMbps, res.DownloadMBps, progressCount)
}

func TestQUICProtobufFileTransferRawStream(t *testing.T) {
	recvDir := t.TempDir()
	srcDir := t.TempDir()

	// Create a 4 MiB test file
	payload := make([]byte, 4*1024*1024)
	for i := range payload {
		payload[i] = byte((i*131 + 7) % 251)
	}
	wantSum := sha256.Sum256(payload)
	wantHex := hex.EncodeToString(wantSum[:])

	srcPath := filepath.Join(srcDir, "sample_4mb.bin")
	if err := os.WriteFile(srcPath, payload, 0o644); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	server := NewQUICNode()
	defer server.Close()
	server.SetReceiveDir(recvDir)
	srvListener := &mockQUICListener{}
	server.SetListener(srvListener)

	port, err := server.StartServer(0)
	if err != nil {
		t.Fatalf("StartServer failed: %v", err)
	}

	client := NewQUICNode()
	defer client.Close()

	addr := fmt.Sprintf("127.0.0.1:%d", port)

	// Test SendClipboard (including openURL=true)
	clipID, err := client.SendClipboard(addr, "phone_1", "Redmi", "https://example.com", "url", true, true)
	if err != nil || clipID == "" {
		t.Fatalf("SendClipboard failed: id=%q err=%v", clipID, err)
	}
	srvListener.mu.Lock()
	gotClips := len(srvListener.clips)
	var firstClip QUICClipboardEvent
	if gotClips > 0 {
		firstClip = srvListener.clips[0]
	}
	srvListener.mu.Unlock()
	if gotClips != 1 || !firstClip.OpenURL || firstClip.Content != "https://example.com" {
		t.Fatalf("unexpected received clipboard event: %+v", firstClip)
	}

	resJSON, err := client.SendFileWithOptions(addr, srcPath, "application/octet-stream", "phone_1", "Redmi", true, nil)
	if err != nil {
		t.Fatalf("SendFileWithOptions failed: %v", err)
	}

	var res QUICFileResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatalf("Unmarshal QUICFileResult failed: %v", err)
	}
	if !res.OK || res.ReceivedBytes != int64(len(payload)) {
		t.Fatalf("unexpected file result: %+v", res)
	}
	if res.SHA256 != wantHex {
		t.Fatalf("sha256 mismatch: got %s, want %s", res.SHA256, wantHex)
	}

	dstBytes, err := os.ReadFile(filepath.Join(recvDir, "sample_4mb.bin"))
	if err != nil {
		t.Fatalf("ReadFile received file failed: %v", err)
	}
	if !bytes.Equal(dstBytes, payload) {
		t.Fatal("received file contents do not match source")
	}

	t.Logf("QUIC Protobuf+RawStream file transfer: %d bytes in %dms (%.2f MB/s), sha256=%s",
		res.ReceivedBytes, res.ElapsedMs, res.AvgMBps, res.SHA256[:16])
}

func TestQUICParallelStripedLargeFileTransfer(t *testing.T) {
	recvDir := t.TempDir()
	srcDir := t.TempDir()

	// 24 MiB file (> 16 MiB threshold -> automatically uses 4 parallel striped QUIC streams!)
	const size = 24 * 1024 * 1024
	payload := make([]byte, size)
	for i := 0; i < size; i += 4096 {
		payload[i] = byte((i / 4096) ^ 0x5A)
		payload[i+4095] = byte((i / 4096) ^ 0xA5)
	}
	wantSum := sha256.Sum256(payload)
	wantHex := hex.EncodeToString(wantSum[:])

	srcPath := filepath.Join(srcDir, "large_24mb.bin")
	if err := os.WriteFile(srcPath, payload, 0o644); err != nil {
		t.Fatalf("WriteFile failed: %v", err)
	}

	server := NewQUICNode()
	defer server.Close()
	server.SetReceiveDir(recvDir)
	srvListener := &mockQUICListener{}
	server.SetListener(srvListener)

	port, err := server.StartServer(0)
	if err != nil {
		t.Fatalf("StartServer failed: %v", err)
	}

	client := NewQUICNode()
	defer client.Close()
	cliListener := &mockQUICListener{}
	client.SetListener(cliListener)

	addr := fmt.Sprintf("127.0.0.1:%d", port)
	resJSON, err := client.SendFileWithID(addr, "tx_parallel_24m", srcPath, "application/octet-stream", "pc1", "PC", false, nil)
	if err != nil {
		t.Fatalf("SendFileWithID(24MB) failed: %v", err)
	}

	var res QUICFileResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatalf("Unmarshal QUICFileResult failed: %v", err)
	}
	if !res.OK || res.ReceivedBytes != size {
		t.Fatalf("unexpected parallel file result: %+v", res)
	}
	if res.SHA256 != wantHex {
		t.Fatalf("sha256 mismatch: got %s, want %s", res.SHA256, wantHex)
	}

	// Verify both sender and receiver received progress events with streams=4
	cliListener.mu.Lock()
	cliProg := append([]QUICTransferProgress(nil), cliListener.progress...)
	cliListener.mu.Unlock()
	srvListener.mu.Lock()
	srvProg := append([]QUICTransferProgress(nil), srvListener.progress...)
	srvListener.mu.Unlock()

	if len(cliProg) == 0 || len(srvProg) == 0 {
		t.Fatalf("expected progress events on both sides, got cli=%d srv=%d", len(cliProg), len(srvProg))
	}
	if cliProg[len(cliProg)-1].Streams != parallelFileStreams {
		t.Fatalf("expected %d parallel streams, got %d", parallelFileStreams, cliProg[len(cliProg)-1].Streams)
	}

	t.Logf("QUIC 4-stream parallel file transfer: %d bytes in %dms (%.2f MB/s / %.1f Mbps), sha256 verified, progress cli=%d srv=%d",
		res.ReceivedBytes, res.ElapsedMs, res.AvgMBps, res.AvgMbps, len(cliProg), len(srvProg))
}


func TestQUICChatProtobuf(t *testing.T) {
	server := NewQUICNode()
	defer server.Close()

	srvListener := &mockQUICListener{}
	server.SetListener(srvListener)

	port, err := server.StartServer(0)
	if err != nil {
		t.Fatalf("StartServer(0) failed: %v", err)
	}
	addr := fmt.Sprintf("127.0.0.1:%d", port)

	client := NewQUICNode()
	defer client.Close()

	resJSON, err := client.SendChat(
		addr,
		"chat-001",
		"dev-iphone",
		"iPhone 16",
		"ios",
		"你好 SuperLink 🚀 https://example.com",
		"url",
		"chat-000",
		"上一条引用消息",
	)
	if err != nil {
		t.Fatalf("SendChat() failed: %v", err)
	}

	var res QUICChatResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatalf("unmarshal QUICChatResult failed: %v", err)
	}
	if !res.OK || res.ID != "chat-001" || res.ReceivedAtMs <= 0 {
		t.Fatalf("unexpected QUICChatResult: %+v", res)
	}

	srvListener.mu.Lock()
	defer srvListener.mu.Unlock()
	if len(srvListener.chats) != 1 {
		t.Fatalf("expected 1 chat event, got %d", len(srvListener.chats))
	}
	got := srvListener.chats[0]
	if got.ID != "chat-001" || got.SenderID != "dev-iphone" || got.SenderName != "iPhone 16" || got.SenderPlatform != "ios" ||
		got.Content != "你好 SuperLink 🚀 https://example.com" || got.ContentType != "url" ||
		got.ReplyToID != "chat-000" || got.ReplyPreview != "上一条引用消息" {
		t.Fatalf("unexpected chat event: %+v", got)
	}
}
