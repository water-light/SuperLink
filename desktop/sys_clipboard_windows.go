//go:build windows

package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/image/bmp"
	_ "golang.org/x/image/webp"
	"golang.org/x/sys/windows"
)

var _ = bmp.Decode

const (
	cfUnicodeText = 13
	cfDIB         = 8
	cfHDROP       = 15
	gmemMoveable  = 0x0002
)

var (
	user32                       = windows.NewLazySystemDLL("user32.dll")
	kernel32                     = windows.NewLazySystemDLL("kernel32.dll")
	procOpenClipboard            = user32.NewProc("OpenClipboard")
	procCloseClipboard           = user32.NewProc("CloseClipboard")
	procEmptyClipboard           = user32.NewProc("EmptyClipboard")
	procGetClipboardData         = user32.NewProc("GetClipboardData")
	procSetClipboardData         = user32.NewProc("SetClipboardData")
	procIsClipboardFormatAvail   = user32.NewProc("IsClipboardFormatAvailable")
	procGetClipboardSequenceNum  = user32.NewProc("GetClipboardSequenceNumber")
	procGlobalAlloc              = kernel32.NewProc("GlobalAlloc")
	procGlobalFree               = kernel32.NewProc("GlobalFree")
	procGlobalLock               = kernel32.NewProc("GlobalLock")
	procGlobalUnlock             = kernel32.NewProc("GlobalUnlock")
)

func getClipboardSequenceNumber() uint32 {
	r, _, _ := procGetClipboardSequenceNum.Call()
	return uint32(r)
}

func openClipboardWithRetry() error {
	for i := 0; i < 6; i++ {
		r, _, _ := procOpenClipboard.Call(0)
		if r != 0 {
			return nil
		}
		time.Sleep(20 * time.Millisecond)
	}
	return errors.New("failed to open Windows clipboard")
}

func allocAndCopyGlobal(data []byte) (uintptr, error) {
	if len(data) == 0 {
		return 0, errors.New("empty clipboard payload")
	}
	hMem, _, err := procGlobalAlloc.Call(gmemMoveable, uintptr(len(data)))
	if hMem == 0 {
		return 0, err
	}
	ptr, _, err := procGlobalLock.Call(hMem)
	if ptr == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return 0, err
	}
	dst := unsafe.Slice((*byte)(unsafe.Pointer(ptr)), len(data))
	copy(dst, data)
	_, _, _ = procGlobalUnlock.Call(hMem)
	return hMem, nil
}

func readSystemClipboardText() (string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	avail, _, _ := procIsClipboardFormatAvail.Call(cfUnicodeText)
	if avail == 0 {
		return "", nil
	}
	if err := openClipboardWithRetry(); err != nil {
		return "", err
	}
	defer func() { _, _, _ = procCloseClipboard.Call() }()

	hMem, _, _ := procGetClipboardData.Call(cfUnicodeText)
	if hMem == 0 {
		return "", nil
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		return "", errors.New("GlobalLock failed")
	}
	defer func() { _, _, _ = procGlobalUnlock.Call(hMem) }()

	return windows.UTF16PtrToString((*uint16)(unsafe.Pointer(ptr))), nil
}

func writeSystemClipboardText(text string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	utf16, err := syscall.UTF16FromString(text)
	if err != nil {
		return err
	}
	raw := unsafe.Slice((*byte)(unsafe.Pointer(&utf16[0])), len(utf16)*2)

	if err := openClipboardWithRetry(); err != nil {
		return err
	}
	defer func() { _, _, _ = procCloseClipboard.Call() }()

	_, _, _ = procEmptyClipboard.Call()

	hMem, err := allocAndCopyGlobal(raw)
	if err != nil {
		return err
	}
	r, _, callErr := procSetClipboardData.Call(cfUnicodeText, hMem)
	if r == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return callErr
	}
	return nil
}

func buildDIBFromImageFile(filePath string) ([]byte, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	img, _, err := image.Decode(f)
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()
	if w <= 0 || h <= 0 {
		return nil, errors.New("empty image dimensions")
	}

	pixelBytes := w * h * 4
	buf := bytes.NewBuffer(make([]byte, 0, 40+pixelBytes))

	// BITMAPINFOHEADER (40 bytes)
	_ = binary.Write(buf, binary.LittleEndian, uint32(40))         // biSize
	_ = binary.Write(buf, binary.LittleEndian, int32(w))           // biWidth
	_ = binary.Write(buf, binary.LittleEndian, int32(h))           // biHeight (positive = bottom-up)
	_ = binary.Write(buf, binary.LittleEndian, uint16(1))          // biPlanes
	_ = binary.Write(buf, binary.LittleEndian, uint16(32))         // biBitCount (BGRA)
	_ = binary.Write(buf, binary.LittleEndian, uint32(0))          // biCompression (BI_RGB)
	_ = binary.Write(buf, binary.LittleEndian, uint32(pixelBytes)) // biSizeImage
	_ = binary.Write(buf, binary.LittleEndian, int32(0))           // biXPelsPerMeter
	_ = binary.Write(buf, binary.LittleEndian, int32(0))           // biYPelsPerMeter
	_ = binary.Write(buf, binary.LittleEndian, uint32(0))          // biClrUsed
	_ = binary.Write(buf, binary.LittleEndian, uint32(0))          // biClrImportant

	row := make([]byte, w*4)
	for y := bounds.Max.Y - 1; y >= bounds.Min.Y; y-- {
		offset := 0
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := img.At(x, y).RGBA()
			row[offset+0] = byte(b >> 8)
			row[offset+1] = byte(g >> 8)
			row[offset+2] = byte(r >> 8)
			row[offset+3] = byte(a >> 8)
			offset += 4
		}
		_, _ = buf.Write(row)
	}
	return buf.Bytes(), nil
}

func buildHDROPFromFilePath(filePath string) ([]byte, error) {
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		absPath = filePath
	}
	utf16, err := syscall.UTF16FromString(absPath)
	if err != nil {
		return nil, err
	}
	// DROPFILES header (20 bytes) + UTF16 path (with single null) + extra null terminator (2 bytes)
	buf := bytes.NewBuffer(make([]byte, 0, 20+len(utf16)*2+2))
	_ = binary.Write(buf, binary.LittleEndian, uint32(20)) // pFiles offset
	_ = binary.Write(buf, binary.LittleEndian, int32(0))   // pt.x
	_ = binary.Write(buf, binary.LittleEndian, int32(0))   // pt.y
	_ = binary.Write(buf, binary.LittleEndian, uint32(0))  // fNC
	_ = binary.Write(buf, binary.LittleEndian, uint32(1))  // fWide = TRUE (UTF-16)

	for _, u := range utf16 {
		_ = binary.Write(buf, binary.LittleEndian, u)
	}
	_ = binary.Write(buf, binary.LittleEndian, uint16(0)) // double null terminator
	return buf.Bytes(), nil
}

// writeSystemClipboardFile writes CF_HDROP (file drop) AND CF_DIB (bitmap image, if decodable)
// onto the Windows system clipboard so Ctrl+V works in both chat apps/editors and File Explorer.
func writeSystemClipboardFile(filePath string, isImage bool) (wroteImage bool, wroteFile bool, err error) {
	var dibBytes []byte
	if isImage {
		if b, dErr := buildDIBFromImageFile(filePath); dErr == nil {
			dibBytes = b
		}
	}
	hdropBytes, hErr := buildHDROPFromFilePath(filePath)
	if hErr != nil && len(dibBytes) == 0 {
		return false, false, hErr
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if err := openClipboardWithRetry(); err != nil {
		return false, false, err
	}
	defer func() { _, _, _ = procCloseClipboard.Call() }()

	_, _, _ = procEmptyClipboard.Call()

	if len(dibBytes) > 0 {
		if hMem, aErr := allocAndCopyGlobal(dibBytes); aErr == nil {
			if r, _, _ := procSetClipboardData.Call(cfDIB, hMem); r != 0 {
				wroteImage = true
			} else {
				_, _, _ = procGlobalFree.Call(hMem)
			}
		}
	}

	if len(hdropBytes) > 0 {
		if hMem, aErr := allocAndCopyGlobal(hdropBytes); aErr == nil {
			if r, _, _ := procSetClipboardData.Call(cfHDROP, hMem); r != 0 {
				wroteFile = true
			} else {
				_, _, _ = procGlobalFree.Call(hMem)
			}
		}
	}

	if !wroteImage && !wroteFile {
		return false, false, errors.New("failed to set Windows clipboard data")
	}
	return wroteImage, wroteFile, nil
}

func openURLInBrowser(rawURL string) error {
	cleaned := strings.TrimSpace(rawURL)
	parsed, err := url.Parse(cleaned)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return errors.New("only http/https URLs are supported")
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", cleaned).Start()
}

func revealFileInExplorer(filePath string) error {
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		absPath = filePath
	}
	return exec.Command("explorer", "/select,"+absPath).Start()
}

func openLocalFile(filePath string) error {
	absPath, err := filepath.Abs(filePath)
	if err != nil {
		absPath = filePath
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", absPath).Start()
}
