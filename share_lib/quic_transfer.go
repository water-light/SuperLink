package sharelib

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"share_lib/pb"
)

const (
	// Files >= 16 MiB automatically use 4 parallel QUIC striped streams to saturate multi-core AES-GCM & LAN bandwidth.
	parallelFileThreshold int64 = 16 * 1024 * 1024
	parallelFileStreams         = 4
	diskWriteBufferSize         = 4 * 1024 * 1024
	maxSyncSHA256FileSize int64 = 64 * 1024 * 1024
)

// QUICTransferProgress is emitted periodically (~150ms) on both sender and receiver.
type QUICTransferProgress struct {
	TransferID       string  `json:"transferId"`
	Direction        string  `json:"direction"` // "send" | "receive"
	RemoteAddr       string  `json:"remoteAddr"`
	PeerName         string  `json:"peerName"`
	FileName         string  `json:"fileName"`
	FileSize         int64   `json:"fileSize"`
	MimeType         string  `json:"mimeType"`
	TransferredBytes int64   `json:"transferredBytes"`
	SpeedBytesPerSec int64   `json:"speedBytesPerSec"`
	AvgMBps          float64 `json:"avgMBps"`
	ETASeconds       int     `json:"etaSeconds"`
	Progress         int     `json:"progress"` // 0..100
	Streams          int     `json:"streams"`
	Status           string  `json:"status"` // "transferring" | "completed" | "failed" | "cancelled"
	SavedPath        string  `json:"savedPath,omitempty"`
	ErrorMessage     string  `json:"errorMessage,omitempty"`
	SyncToClipboard  bool    `json:"syncToClipboard"`
	TimestampMs      int64   `json:"timestampMs"`
}

type inboundFileSession struct {
	transferID    string
	file          *os.File
	fileSize      int64
	receivedBytes atomic.Int64
	ctx           context.Context
	cancel        context.CancelFunc
}

func isImageFile(fileName string, mimeType string) bool {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(mimeType)), "image/") {
		return true
	}
	ext := strings.ToLower(filepath.Ext(fileName))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp":
		return true
	default:
		return false
	}
}

func uniqueDestPath(dir string, baseName string) string {
	dst := filepath.Join(dir, baseName)
	if _, err := os.Stat(dst); os.IsNotExist(err) {
		return dst
	}
	ext := filepath.Ext(baseName)
	stem := strings.TrimSuffix(baseName, ext)
	return filepath.Join(dir, fmt.Sprintf("%s_%d%s", stem, time.Now().UnixMilli()%100000, ext))
}

func (n *QUICNode) registerCancel(transferID string, cancel context.CancelFunc) {
	n.mu.Lock()
	n.activeCancels[transferID] = cancel
	n.mu.Unlock()
}

func (n *QUICNode) unregisterCancel(transferID string) {
	n.mu.Lock()
	delete(n.activeCancels, transferID)
	n.mu.Unlock()
}

// CancelTransfer cancels an active send or receive file transfer by ID.
func (n *QUICNode) CancelTransfer(transferID string) bool {
	n.mu.Lock()
	cancel, ok := n.activeCancels[transferID]
	n.mu.Unlock()
	if ok && cancel != nil {
		cancel()
		return true
	}
	return false
}

func (n *QUICNode) emitTransferProgress(p QUICTransferProgress) {
	n.mu.Lock()
	l := n.listener
	n.mu.Unlock()
	if l == nil {
		return
	}
	if p.TimestampMs == 0 {
		p.TimestampMs = time.Now().UnixMilli()
	}
	if raw, err := json.Marshal(p); err == nil {
		l.OnTransferProgress(string(raw))
	}
}

func (n *QUICNode) startTransferProgressLoop(
	stopCh <-chan struct{},
	base QUICTransferProgress,
	start time.Time,
	counter *atomic.Int64,
	speedListener QUICSpeedListener,
) {
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()

	var lastBytes int64
	lastAt := start

	for {
		select {
		case <-stopCh:
			return
		case now := <-ticker.C:
			cur := counter.Load()
			dt := now.Sub(lastAt).Seconds()
			if dt <= 0 {
				dt = 0.001
			}
			elapsed := now.Sub(start)
			elSec := elapsed.Seconds()
			if elSec <= 0 {
				elSec = 0.001
			}

			instBytesPerSec := int64(float64(cur-lastBytes) / dt)
			avgBytesPerSec := float64(cur) / elSec
			avgMBps := avgBytesPerSec / (1024.0 * 1024.0)

			pct := 0
			etaSec := 0
			if base.FileSize > 0 {
				pct = int((cur * 100) / base.FileSize)
				if pct > 99 {
					pct = 99
				}
				rem := base.FileSize - cur
				if rem > 0 && avgBytesPerSec > 0 {
					etaSec = int(float64(rem)/avgBytesPerSec + 0.5)
				}
			}

			prog := base
			prog.TransferredBytes = cur
			prog.SpeedBytesPerSec = instBytesPerSec
			prog.AvgMBps = round2(avgMBps)
			prog.ETASeconds = etaSec
			prog.Progress = pct
			prog.Status = "transferring"
			prog.TimestampMs = now.UnixMilli()
			n.emitTransferProgress(prog)

			if speedListener != nil {
				instMbps := (float64(instBytesPerSec) * 8.0) / 1_000_000.0
				avgMbps := (avgBytesPerSec * 8.0) / 1_000_000.0
				emitSpeedProgress(speedListener, QUICSpeedProgress{
					Target:           base.RemoteAddr,
					Phase:            "file",
					InstantMbps:      round2(instMbps),
					InstantMBps:      round2(instMbps / 8.0),
					AvgMbps:          round2(avgMbps),
					AvgMBps:          round2(avgMbps / 8.0),
					BytesTransferred: cur,
					ElapsedMs:        elapsed.Milliseconds(),
					Progress:         pct,
				})
			}

			lastBytes = cur
			lastAt = now
		}
	}
}

// SendFile sends a local file over QUIC (default options).
func (n *QUICNode) SendFile(addr string, filePath string, listener QUICSpeedListener) (string, error) {
	return n.SendFileWithOptions(addr, filePath, "", "", "", false, listener)
}

// SendFileWithOptions sends a local file over QUIC with metadata and optional clipboard sync.
func (n *QUICNode) SendFileWithOptions(
	addr string,
	filePath string,
	mimeType string,
	senderID string,
	senderName string,
	syncToClipboard bool,
	listener QUICSpeedListener,
) (string, error) {
	return n.SendFileWithID(addr, "", filePath, mimeType, senderID, senderName, syncToClipboard, listener)
}

// SendFileWithID sends a local file by path with caller-supplied transferID (auto-generated if empty).
func (n *QUICNode) SendFileWithID(
	addr string,
	transferID string,
	filePath string,
	mimeType string,
	senderID string,
	senderName string,
	syncToClipboard bool,
	listener QUICSpeedListener,
) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	return n.sendOpenedFile(
		addr,
		transferID,
		f,
		filepath.Base(filePath),
		info.Size(),
		mimeType,
		senderID,
		senderName,
		syncToClipboard,
		true,
		listener,
	)
}

// SendFileFD streams directly from an OS file descriptor (e.g. Android ContentResolver ParcelFileDescriptor.detachFd())
// with ZERO intermediate disk copy! Takes ownership of fd and closes it when finished.
func (n *QUICNode) SendFileFD(
	addr string,
	fd int,
	transferID string,
	fileName string,
	fileSize int64,
	mimeType string,
	senderID string,
	senderName string,
	syncToClipboard bool,
	listener QUICSpeedListener,
) (string, error) {
	if fd < 0 {
		return "", errors.New("invalid file descriptor")
	}
	f := os.NewFile(uintptr(fd), fileName)
	if f == nil {
		return "", errors.New("failed to wrap file descriptor")
	}
	defer func() { _ = f.Close() }()

	if fileSize <= 0 {
		if info, err := f.Stat(); err == nil && info.Size() > 0 {
			fileSize = info.Size()
		}
	}

	// Probe whether the FD supports random-access ReadAt (seekable regular file vs pipe).
	canReadAt := false
	if fileSize >= parallelFileThreshold {
		var probe [1]byte
		if _, err := f.ReadAt(probe[:], 0); err == nil || errors.Is(err, io.EOF) {
			canReadAt = true
		}
	}

	return n.sendOpenedFile(
		addr,
		transferID,
		f,
		filepath.Base(fileName),
		fileSize,
		mimeType,
		senderID,
		senderName,
		syncToClipboard,
		canReadAt,
		listener,
	)
}

func (n *QUICNode) sendOpenedFile(
	addr string,
	transferID string,
	f *os.File,
	fileName string,
	fileSize int64,
	mimeType string,
	senderID string,
	senderName string,
	syncToClipboard bool,
	canReadAt bool,
	listener QUICSpeedListener,
) (string, error) {
	if strings.TrimSpace(transferID) == "" {
		transferID = fmt.Sprintf("tx-%d", time.Now().UnixNano())
	}
	if strings.TrimSpace(fileName) == "" {
		fileName = "file_" + transferID
	}

	wantStreams := 1
	if canReadAt && fileSize >= parallelFileThreshold {
		wantStreams = parallelFileStreams
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	n.registerCancel(transferID, cancel)
	defer func() {
		cancel()
		n.unregisterCancel(transferID)
	}()

	baseProg := QUICTransferProgress{
		TransferID:      transferID,
		Direction:       "send",
		RemoteAddr:      strings.TrimSpace(addr),
		PeerName:        strings.TrimSpace(addr),
		FileName:        fileName,
		FileSize:        fileSize,
		MimeType:        mimeType,
		Streams:         wantStreams,
		SyncToClipboard: syncToClipboard,
	}

	ctrlStream, conn, err := n.openStreamWithRetry(ctx, addr)
	if err != nil {
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}
	defer func() { _ = ctrlStream.Close() }()

	if err := writeControlFrame(ctrlStream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_FILE_OFFER,
		Payload: &pb.ControlFrame_FileOffer{
			FileOffer: &pb.FileOfferPayload{
				TransferId:      transferID,
				FileName:        fileName,
				FileSize:        fileSize,
				MimeType:        mimeType,
				SenderId:        senderID,
				SenderName:      senderName,
				SyncToClipboard: syncToClipboard,
				ParallelStreams: uint32(wantStreams),
			},
		},
	}); err != nil {
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}

	acceptFrame, err := readControlFrame(ctrlStream)
	if err != nil {
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}
	accept := acceptFrame.GetFileAccept()
	if acceptFrame.GetType() != pb.FrameType_FRAME_TYPE_FILE_ACCEPT || accept == nil || !accept.GetAccepted() {
		reason := "rejected by peer"
		if accept != nil && accept.GetReason() != "" {
			reason = accept.GetReason()
		}
		err := errors.New(reason)
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}

	activeStreams := int(accept.GetParallelStreams())
	if activeStreams < 1 {
		activeStreams = 1
	}
	if activeStreams > wantStreams {
		activeStreams = wantStreams
	}
	baseProg.Streams = activeStreams

	var sentBytes atomic.Int64
	start := time.Now()
	baseProg.Status = "transferring"
	n.emitTransferProgress(baseProg)

	stopProgress := make(chan struct{})
	go n.startTransferProgressLoop(stopProgress, baseProg, start, &sentBytes, listener)

	var sendErr error
	if activeStreams > 1 && canReadAt && fileSize > 0 {
		sendErr = n.sendFileParallelStripes(ctx, conn, transferID, f, fileSize, activeStreams, &sentBytes)
	} else {
		sendErr = n.sendFileSingleStream(ctx, ctrlStream, f, &sentBytes)
	}

	// Signal end of upload on control stream so receiver finalizes.
	_ = ctrlStream.Close()
	close(stopProgress)

	if sendErr != nil {
		n.emitFailedOrCancelled(baseProg, ctx, sendErr)
		return "", sendErr
	}

	doneFrame, err := readControlFrame(ctrlStream)
	if err != nil {
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}
	done := doneFrame.GetFileComplete()
	if doneFrame.GetType() != pb.FrameType_FRAME_TYPE_FILE_COMPLETE || done == nil {
		err := errors.New("missing file complete frame")
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}
	if !done.GetOk() {
		err := fmt.Errorf("file transfer failed: %s", done.GetError())
		n.emitFailedOrCancelled(baseProg, ctx, err)
		return "", err
	}

	elapsed := time.Since(start)
	elSec := elapsed.Seconds()
	if elSec <= 0 {
		elSec = 0.001
	}
	avgMBps := (float64(done.GetReceivedBytes()) / (1024.0 * 1024.0)) / elSec
	avgMbps := (float64(done.GetReceivedBytes()) * 8.0) / (elSec * 1_000_000.0)

	doneProg := baseProg
	doneProg.TransferredBytes = done.GetReceivedBytes()
	doneProg.AvgMBps = round2(avgMBps)
	doneProg.SpeedBytesPerSec = int64(float64(done.GetReceivedBytes()) / elSec)
	doneProg.Progress = 100
	doneProg.ETASeconds = 0
	doneProg.Status = "completed"
	n.emitTransferProgress(doneProg)

	res := QUICFileResult{
		TransferID:    transferID,
		FileName:      fileName,
		FileSize:      fileSize,
		ReceivedBytes: done.GetReceivedBytes(),
		SHA256:        done.GetSha256(),
		AvgMbps:       round2(avgMbps),
		AvgMBps:       round2(avgMBps),
		ElapsedMs:     elapsed.Milliseconds(),
		OK:            true,
	}
	raw, err := json.Marshal(res)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (n *QUICNode) sendFileSingleStream(
	ctx context.Context,
	stream *quic.Stream,
	f *os.File,
	sentBytes *atomic.Int64,
) error {
	buf := sinkBufPool.Get().([]byte)
	defer sinkBufPool.Put(buf)

	for {
		if err := ctx.Err(); err != nil {
			stream.CancelWrite(1)
			return err
		}
		nr, rErr := f.Read(buf)
		if nr > 0 {
			nw, wErr := stream.Write(buf[:nr])
			if nw > 0 {
				sentBytes.Add(int64(nw))
			}
			if wErr != nil {
				return wErr
			}
		}
		if rErr == io.EOF {
			return nil
		}
		if rErr != nil {
			return rErr
		}
	}
}

func (n *QUICNode) sendFileParallelStripes(
	ctx context.Context,
	conn *quic.Conn,
	transferID string,
	f *os.File,
	fileSize int64,
	streams int,
	sentBytes *atomic.Int64,
) error {
	stripeSize := (fileSize + int64(streams) - 1) / int64(streams)
	var (
		wg       sync.WaitGroup
		firstErr atomic.Value
	)

	for i := 0; i < streams; i++ {
		offset := int64(i) * stripeSize
		if offset >= fileSize {
			break
		}
		length := stripeSize
		if offset+length > fileSize {
			length = fileSize - offset
		}

		wg.Add(1)
		go func(idx int, off int64, ln int64) {
			defer wg.Done()
			s, err := conn.OpenStreamSync(ctx)
			if err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}
			defer func() { _ = s.Close() }()

			if err := writeControlFrame(s, &pb.ControlFrame{
				Type: pb.FrameType_FRAME_TYPE_FILE_CHUNK_REQ,
				Payload: &pb.ControlFrame_FileChunkReq{
					FileChunkReq: &pb.FileChunkReq{
						TransferId:  transferID,
						Offset:      off,
						Length:      ln,
						StreamIndex: uint32(idx),
					},
				},
			}); err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}

			buf := sinkBufPool.Get().([]byte)
			defer sinkBufPool.Put(buf)

			pos := off
			remaining := ln
			for remaining > 0 {
				if err := ctx.Err(); err != nil {
					s.CancelWrite(1)
					firstErr.CompareAndSwap(nil, err)
					return
				}
				toRead := int64(len(buf))
				if remaining < toRead {
					toRead = remaining
				}
				nr, rErr := f.ReadAt(buf[:toRead], pos)
				if nr > 0 {
					nw, wErr := s.Write(buf[:nr])
					if nw > 0 {
						sentBytes.Add(int64(nw))
					}
					if wErr != nil {
						firstErr.CompareAndSwap(nil, wErr)
						return
					}
					pos += int64(nr)
					remaining -= int64(nr)
				}
				if rErr != nil {
					if errors.Is(rErr, io.EOF) && remaining == 0 {
						break
					}
					firstErr.CompareAndSwap(nil, rErr)
					return
				}
			}

			// Close write side of this stripe and wait for FileChunkAck.
			_ = s.Close()
			ackFrame, err := readControlFrame(s)
			if err != nil {
				firstErr.CompareAndSwap(nil, err)
				return
			}
			ack := ackFrame.GetFileChunkAck()
			if ackFrame.GetType() != pb.FrameType_FRAME_TYPE_FILE_CHUNK_ACK || ack == nil || !ack.GetOk() {
				msg := "stripe ack failed"
				if ack != nil && ack.GetError() != "" {
					msg = ack.GetError()
				}
				firstErr.CompareAndSwap(nil, errors.New(msg))
			}
		}(i, offset, length)
	}

	wg.Wait()
	if v := firstErr.Load(); v != nil {
		return v.(error)
	}
	return nil
}

func (n *QUICNode) handleIncomingFileOffer(stream *quic.Stream, remote string, offer *pb.FileOfferPayload) {
	if offer == nil || strings.TrimSpace(offer.GetFileName()) == "" {
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_FILE_ACCEPT,
			Payload: &pb.ControlFrame_FileAccept{
				FileAccept: &pb.FileAcceptPayload{
					Accepted: false,
					Reason:   "invalid file offer",
				},
			},
		})
		return
	}

	transferID := offer.GetTransferId()
	if strings.TrimSpace(transferID) == "" {
		transferID = fmt.Sprintf("rx-%d", time.Now().UnixNano())
	}

	n.mu.Lock()
	recvDir := n.receiveDir
	n.mu.Unlock()
	if recvDir == "" {
		recvDir = os.TempDir()
	}
	if err := os.MkdirAll(recvDir, 0o755); err != nil {
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_FILE_ACCEPT,
			Payload: &pb.ControlFrame_FileAccept{
				FileAccept: &pb.FileAcceptPayload{
					TransferId: transferID,
					Accepted:   false,
					Reason:     err.Error(),
				},
			},
		})
		return
	}

	safeName := filepath.Base(offer.GetFileName())
	finalPath := uniqueDestPath(recvDir, safeName)
	partPath := finalPath + ".superlink.part"

	f, err := os.Create(partPath)
	if err != nil {
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_FILE_ACCEPT,
			Payload: &pb.ControlFrame_FileAccept{
				FileAccept: &pb.FileAcceptPayload{
					TransferId: transferID,
					Accepted:   false,
					Reason:     err.Error(),
				},
			},
		})
		return
	}

	fileSize := offer.GetFileSize()
	wantParallel := int(offer.GetParallelStreams())
	if wantParallel < 1 {
		wantParallel = 1
	}
	if wantParallel > parallelFileStreams {
		wantParallel = parallelFileStreams
	}
	if fileSize > 0 {
		// Pre-allocate contiguous space on disk (required for parallel WriteAt & faster on flash storage).
		if err := f.Truncate(fileSize); err != nil {
			wantParallel = 1
		}
	} else {
		wantParallel = 1
	}

	ctx, cancel := context.WithCancel(context.Background())
	sess := &inboundFileSession{
		transferID: transferID,
		file:       f,
		fileSize:   fileSize,
		ctx:        ctx,
		cancel:     cancel,
	}

	n.registerCancel(transferID, cancel)
	if wantParallel > 1 {
		n.mu.Lock()
		n.inboundSessions[transferID] = sess
		n.mu.Unlock()
	}

	cleanupPart := true
	defer func() {
		cancel()
		n.unregisterCancel(transferID)
		if wantParallel > 1 {
			n.mu.Lock()
			delete(n.inboundSessions, transferID)
			n.mu.Unlock()
		}
		_ = f.Close()
		if cleanupPart {
			_ = os.Remove(partPath)
		}
	}()

	if err := writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_FILE_ACCEPT,
		Payload: &pb.ControlFrame_FileAccept{
			FileAccept: &pb.FileAcceptPayload{
				TransferId:      transferID,
				Accepted:        true,
				ResumeOffset:    0,
				ParallelStreams: uint32(wantParallel),
			},
		},
	}); err != nil {
		return
	}

	peerName := strings.TrimSpace(offer.GetSenderName())
	if peerName == "" {
		peerName = remote
	}
	baseProg := QUICTransferProgress{
		TransferID:      transferID,
		Direction:       "receive",
		RemoteAddr:      remote,
		PeerName:        peerName,
		FileName:        safeName,
		FileSize:        fileSize,
		MimeType:        offer.GetMimeType(),
		Streams:         wantParallel,
		SyncToClipboard: offer.GetSyncToClipboard(),
	}
	baseProg.Status = "transferring"
	n.emitTransferProgress(baseProg)

	start := time.Now()
	stopProgress := make(chan struct{})
	go n.startTransferProgressLoop(stopProgress, baseProg, start, &sess.receivedBytes, nil)

	var (
		received int64
		sumHex   string
		recvErr  error
	)

	if wantParallel > 1 {
		// Wait until sender closes write side of control stream (signaling all parallel stripes finished) or cancels.
		doneRead := make(chan error, 1)
		go func() {
			var drain [16]byte
			_, err := stream.Read(drain[:])
			if errors.Is(err, io.EOF) {
				doneRead <- nil
				return
			}
			doneRead <- err
		}()

		select {
		case <-ctx.Done():
			recvErr = ctx.Err()
		case err := <-doneRead:
			recvErr = err
		}
		received = sess.receivedBytes.Load()
		if recvErr == nil && fileSize > 0 && received != fileSize {
			recvErr = fmt.Errorf("incomplete parallel transfer: got %d of %d bytes", received, fileSize)
		}
	} else {
		// High-speed buffered single-stream receive (4 MiB disk write buffer + 1 MiB network chunk).
		bw := bufio.NewWriterSize(f, diskWriteBufferSize)
		buf := sinkBufPool.Get().([]byte)
		defer sinkBufPool.Put(buf)

		computeHash := fileSize <= maxSyncSHA256FileSize
		hasher := sha256.New()
		var reader io.Reader = stream
		if fileSize > 0 {
			reader = io.LimitReader(stream, fileSize)
		}

		for {
			if err := ctx.Err(); err != nil {
				recvErr = err
				break
			}
			nr, rErr := reader.Read(buf)
			if nr > 0 {
				if _, wErr := bw.Write(buf[:nr]); wErr != nil {
					recvErr = wErr
					break
				}
				if computeHash {
					_, _ = hasher.Write(buf[:nr])
				}
				received += int64(nr)
				sess.receivedBytes.Store(received)
			}
			if rErr == io.EOF {
				break
			}
			if rErr != nil {
				recvErr = rErr
				break
			}
		}

		if recvErr == nil {
			recvErr = bw.Flush()
		}
		if recvErr == nil && computeHash {
			sumHex = hex.EncodeToString(hasher.Sum(nil))
		}
	}

	close(stopProgress)

	ok := recvErr == nil && (fileSize <= 0 || received == fileSize)
	if ok {
		if err := f.Close(); err != nil {
			ok = false
			recvErr = err
		} else if err := os.Rename(partPath, finalPath); err != nil {
			ok = false
			recvErr = err
		} else {
			cleanupPart = false
			// Compute SHA-256 for parallel transfers <= 64 MiB for verification.
			if sumHex == "" && fileSize <= maxSyncSHA256FileSize {
				sumHex = computeFileSHA256(finalPath)
			}
		}
	}

	if ok && offer.GetSha256() != "" && sumHex != "" && !strings.EqualFold(offer.GetSha256(), sumHex) {
		ok = false
		recvErr = errors.New("sha256 mismatch")
	}

	errMsg := ""
	if recvErr != nil {
		errMsg = recvErr.Error()
	}

	_ = writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_FILE_COMPLETE,
		Payload: &pb.ControlFrame_FileComplete{
			FileComplete: &pb.FileCompletePayload{
				TransferId:    transferID,
				Ok:            ok,
				ReceivedBytes: received,
				Sha256:        sumHex,
				Error:         errMsg,
			},
		},
	})

	if !ok {
		n.emitFailedOrCancelled(baseProg, ctx, recvErr)
		return
	}

	elapsed := time.Since(start).Seconds()
	if elapsed <= 0 {
		elapsed = 0.001
	}
	avgMBps := (float64(received) / (1024.0 * 1024.0)) / elapsed

	doneProg := baseProg
	doneProg.TransferredBytes = received
	doneProg.AvgMBps = round2(avgMBps)
	doneProg.SpeedBytesPerSec = int64(float64(received) / elapsed)
	doneProg.Progress = 100
	doneProg.ETASeconds = 0
	doneProg.Status = "completed"
	doneProg.SavedPath = finalPath
	n.emitTransferProgress(doneProg)

	ev := QUICFileReceivedEvent{
		TransferID:      transferID,
		RemoteAddr:      remote,
		SenderID:        offer.GetSenderId(),
		SenderName:      offer.GetSenderName(),
		FileName:        safeName,
		SavedPath:       finalPath,
		FileSize:        received,
		MimeType:        offer.GetMimeType(),
		SHA256:          sumHex,
		SyncToClipboard: offer.GetSyncToClipboard(),
		IsImage:         isImageFile(safeName, offer.GetMimeType()),
		TimestampMs:     time.Now().UnixMilli(),
	}
	n.mu.Lock()
	l := n.listener
	n.mu.Unlock()
	if l != nil {
		if raw, err := json.Marshal(ev); err == nil {
			l.OnFileReceived(string(raw))
		}
	}
}

func (n *QUICNode) handleIncomingFileChunk(stream *quic.Stream, req *pb.FileChunkReq) {
	if req == nil || strings.TrimSpace(req.GetTransferId()) == "" {
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_FILE_CHUNK_ACK,
			Payload: &pb.ControlFrame_FileChunkAck{
				FileChunkAck: &pb.FileChunkAck{Ok: false, Error: "invalid chunk request"},
			},
		})
		return
	}

	n.mu.Lock()
	sess, ok := n.inboundSessions[req.GetTransferId()]
	n.mu.Unlock()
	if !ok || sess == nil {
		_ = writeControlFrame(stream, &pb.ControlFrame{
			Type: pb.FrameType_FRAME_TYPE_FILE_CHUNK_ACK,
			Payload: &pb.ControlFrame_FileChunkAck{
				FileChunkAck: &pb.FileChunkAck{
					TransferId:  req.GetTransferId(),
					StreamIndex: req.GetStreamIndex(),
					Ok:          false,
					Error:       "unknown transfer session",
				},
			},
		})
		return
	}

	buf := sinkBufPool.Get().([]byte)
	defer sinkBufPool.Put(buf)

	pos := req.GetOffset()
	remaining := req.GetLength()
	var written int64
	var writeErr error

	for remaining > 0 {
		if err := sess.ctx.Err(); err != nil {
			writeErr = err
			break
		}
		toRead := int64(len(buf))
		if remaining < toRead {
			toRead = remaining
		}
		nr, rErr := stream.Read(buf[:toRead])
		if nr > 0 {
			nw, wErr := sess.file.WriteAt(buf[:nr], pos)
			if nw > 0 {
				pos += int64(nw)
				remaining -= int64(nw)
				written += int64(nw)
				sess.receivedBytes.Add(int64(nw))
			}
			if wErr != nil {
				writeErr = wErr
				break
			}
		}
		if rErr == io.EOF {
			break
		}
		if rErr != nil {
			writeErr = rErr
			break
		}
	}

	ackOK := writeErr == nil && remaining == 0
	errMsg := ""
	if writeErr != nil {
		errMsg = writeErr.Error()
	} else if remaining != 0 {
		errMsg = fmt.Sprintf("short stripe read: %d bytes remaining", remaining)
	}

	_ = writeControlFrame(stream, &pb.ControlFrame{
		Type: pb.FrameType_FRAME_TYPE_FILE_CHUNK_ACK,
		Payload: &pb.ControlFrame_FileChunkAck{
			FileChunkAck: &pb.FileChunkAck{
				TransferId:   req.GetTransferId(),
				StreamIndex:  req.GetStreamIndex(),
				Ok:           ackOK,
				WrittenBytes: written,
				Error:        errMsg,
			},
		},
	})
}

func (n *QUICNode) emitFailedOrCancelled(base QUICTransferProgress, ctx context.Context, err error) {
	p := base
	if errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled) {
		p.Status = "cancelled"
		p.ErrorMessage = "已取消传输"
	} else {
		p.Status = "failed"
		if err != nil {
			p.ErrorMessage = err.Error()
		}
	}
	n.emitTransferProgress(p)
}

func computeFileSHA256(filePath string) string {
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	buf := sinkBufPool.Get().([]byte)
	defer sinkBufPool.Put(buf)
	if _, err := io.CopyBuffer(h, f, buf); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

