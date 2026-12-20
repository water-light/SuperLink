//go:build windows

package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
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
	shell32                      = windows.NewLazySystemDLL("shell32.dll")
	procOpenClipboard            = user32.NewProc("OpenClipboard")
	procCloseClipboard           = user32.NewProc("CloseClipboard")
	procEmptyClipboard           = user32.NewProc("EmptyClipboard")
	procGetClipboardData         = user32.NewProc("GetClipboardData")
	procSetClipboardData         = user32.NewProc("SetClipboardData")
	procIsClipboardFormatAvail   = user32.NewProc("IsClipboardFormatAvailable")
	procGetClipboardSequenceNum  = user32.NewProc("GetClipboardSequenceNumber")
	procMessageBeep              = user32.NewProc("MessageBeep")
	procFindWindowW              = user32.NewProc("FindWindowW")
	procGetForegroundWindow      = user32.NewProc("GetForegroundWindow")
	procFlashWindowEx            = user32.NewProc("FlashWindowEx")
	procGlobalAlloc              = kernel32.NewProc("GlobalAlloc")
	procGlobalFree               = kernel32.NewProc("GlobalFree")
	procGlobalLock               = kernel32.NewProc("GlobalLock")
	procGlobalUnlock             = kernel32.NewProc("GlobalUnlock")
	procGlobalSize               = kernel32.NewProc("GlobalSize")
	procDragQueryFileW           = shell32.NewProc("DragQueryFileW")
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

// readSystemClipboardFiles inspects the Windows clipboard for copied Explorer files (CF_HDROP)
// or a raw screenshot bitmap (CF_DIB). Screenshots are encoded to a temp PNG so QUIC can stream them.
func readSystemClipboardFiles() ([]string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hasHDrop, _, _ := procIsClipboardFormatAvail.Call(cfHDROP)
	hasDIB, _, _ := procIsClipboardFormatAvail.Call(cfDIB)
	if hasHDrop == 0 && hasDIB == 0 {
		return nil, nil
	}

	if err := openClipboardWithRetry(); err != nil {
		return nil, err
	}

	var filePaths []string
	var dibCopy []byte

	if hasHDrop != 0 {
		hDrop, _, _ := procGetClipboardData.Call(cfHDROP)
		if hDrop != 0 {
			cnt, _, _ := procDragQueryFileW.Call(hDrop, 0xFFFFFFFF, 0, 0)
			for i := uintptr(0); i < cnt; i++ {
				need, _, _ := procDragQueryFileW.Call(hDrop, i, 0, 0)
				if need == 0 || need > 32768 {
					continue
				}
				buf := make([]uint16, need+1)
				_, _, _ = procDragQueryFileW.Call(hDrop, i, uintptr(unsafe.Pointer(&buf[0])), need+1)
				p := syscall.UTF16ToString(buf)
				if p == "" {
					continue
				}
				if info, err := os.Stat(p); err == nil && !info.IsDir() {
					filePaths = append(filePaths, p)
				}
			}
		}
	}

	if len(filePaths) == 0 && hasDIB != 0 {
		hMem, _, _ := procGetClipboardData.Call(cfDIB)
		if hMem != 0 {
			sz, _, _ := procGlobalSize.Call(hMem)
			if sz >= 40 && sz <= 80*1024*1024 {
				ptr, _, _ := procGlobalLock.Call(hMem)
				if ptr != 0 {
					dibCopy = make([]byte, sz)
					copy(dibCopy, unsafe.Slice((*byte)(unsafe.Pointer(ptr)), sz))
					_, _, _ = procGlobalUnlock.Call(hMem)
				}
			}
		}
	}

	_, _, _ = procCloseClipboard.Call()

	if len(filePaths) > 0 {
		return filePaths, nil
	}
	if len(dibCopy) >= 40 {
		pngPath, err := saveDIBToTempPNG(dibCopy)
		if err != nil {
			return nil, err
		}
		return []string{pngPath}, nil
	}
	return nil, nil
}

func saveDIBToTempPNG(dib []byte) (string, error) {
	img, err := decodeDIBBytes(dib)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(os.TempDir(), "SuperLinkPaste")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	outPath := filepath.Join(dir, fmt.Sprintf("screenshot_%s.png", time.Now().Format("20060102_150405_000")))
	f, err := os.Create(outPath)
	if err != nil {
		return "", err
	}
	if err := png.Encode(f, img); err != nil {
		_ = f.Close()
		_ = os.Remove(outPath)
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	return outPath, nil
}

func decodeDIBBytes(dib []byte) (image.Image, error) {
	if len(dib) < 40 {
		return nil, errors.New("clipboard DIB too small")
	}
	biSize := binary.LittleEndian.Uint32(dib[0:4])
	width := int(int32(binary.LittleEndian.Uint32(dib[4:8])))
	heightSigned := int(int32(binary.LittleEndian.Uint32(dib[8:12])))
	bitCount := binary.LittleEndian.Uint16(dib[14:16])
	compression := binary.LittleEndian.Uint32(dib[16:20])
	clrUsed := binary.LittleEndian.Uint32(dib[32:36])

	// First try standard BMP wrapper with golang.org/x/image/bmp (handles 8/24/32 BI_RGB).
	extraMasks := uint32(0)
	if compression == 3 && biSize == 40 { // BI_BITFIELDS adds 3 DWORD masks after 40-byte header
		extraMasks = 12
	}
	paletteBytes := clrUsed * 4
	if clrUsed == 0 && bitCount <= 8 {
		paletteBytes = (1 << bitCount) * 4
	}
	pixelOffset := 14 + biSize + extraMasks + paletteBytes

	if int(biSize) >= 40 && compression == 0 {
		var bmpBuf bytes.Buffer
		bmpBuf.Grow(14 + len(dib))
		bmpBuf.WriteString("BM")
		_ = binary.Write(&bmpBuf, binary.LittleEndian, uint32(14+len(dib)))
		_ = binary.Write(&bmpBuf, binary.LittleEndian, uint32(0))
		_ = binary.Write(&bmpBuf, binary.LittleEndian, pixelOffset)
		bmpBuf.Write(dib)
		if img, err := bmp.Decode(bytes.NewReader(bmpBuf.Bytes())); err == nil {
			return img, nil
		}
	}

	// Direct 32-bit / 24-bit DIB fallback (handles Windows 10/11 Win+Shift+S BI_BITFIELDS screenshots).
	topDown := heightSigned < 0
	height := heightSigned
	if height < 0 {
		height = -height
	}
	if width <= 0 || height <= 0 || width > 16384 || height > 16384 {
		return nil, fmt.Errorf("unsupported DIB dimensions: %dx%d", width, height)
	}
	dataOffset := int(biSize + extraMasks + paletteBytes)
	if dataOffset >= len(dib) {
		return nil, errors.New("invalid DIB pixel offset")
	}
	pixels := dib[dataOffset:]

	switch bitCount {
	case 32:
		stride := width * 4
		if len(pixels) < stride*height {
			return nil, errors.New("truncated 32-bit DIB")
		}
		out := image.NewNRGBA(image.Rect(0, 0, width, height))
		// Detect whether alpha channel carries real non-zero data (Windows screenshots often set A=0).
		hasAlpha := false
		for i := 3; i < stride*height; i += 4 {
			if pixels[i] != 0 {
				hasAlpha = true
				break
			}
		}
		for y := 0; y < height; y++ {
			srcY := height - 1 - y
			if topDown {
				srcY = y
			}
			srcRow := pixels[srcY*stride : srcY*stride+stride]
			for x := 0; x < width; x++ {
				b := srcRow[x*4+0]
				g := srcRow[x*4+1]
				r := srcRow[x*4+2]
				a := byte(255)
				if hasAlpha {
					a = srcRow[x*4+3]
				}
				out.SetNRGBA(x, y, color.NRGBA{R: r, G: g, B: b, A: a})
			}
		}
		return out, nil

	case 24:
		stride := ((width*3 + 3) / 4) * 4
		if len(pixels) < stride*height {
			return nil, errors.New("truncated 24-bit DIB")
		}
		out := image.NewNRGBA(image.Rect(0, 0, width, height))
		for y := 0; y < height; y++ {
			srcY := height - 1 - y
			if topDown {
				srcY = y
			}
			srcRow := pixels[srcY*stride : srcY*stride+stride]
			for x := 0; x < width; x++ {
				out.SetNRGBA(x, y, color.NRGBA{
					R: srcRow[x*3+2],
					G: srcRow[x*3+1],
					B: srcRow[x*3+0],
					A: 255,
				})
			}
		}
		return out, nil
	}

	return nil, fmt.Errorf("unsupported clipboard DIB bit depth: %d", bitCount)
}

type flashWInfo struct {
	cbSize    uint32
	hwnd      uintptr
	dwFlags   uint32
	uCount    uint32
	dwTimeout uint32
}

// notifyDesktopSystem triggers a subtle Windows taskbar flash + native Windows Toast popup
// (only pops system Toast when the SuperLink window is not in the foreground).
func notifyDesktopSystem(title, body string, playSound bool, showSystemPopup bool) {
	if playSound {
		// Subtle Windows notification chime (MB_ICONASTERISK)
		go func() {
			_, _, _ = procMessageBeep.Call(0x00000040)
		}()
	}

	// Flash taskbar icon if SuperLink window is currently unfocused
	titlePtr, err := syscall.UTF16PtrFromString("SuperLink · 局域网极速互联")
	if err == nil {
		hwnd, _, _ := procFindWindowW.Call(0, uintptr(unsafe.Pointer(titlePtr)))
		if hwnd != 0 {
			fg, _, _ := procGetForegroundWindow.Call()
			if fg != hwnd {
				fi := flashWInfo{
					cbSize:    uint32(unsafe.Sizeof(flashWInfo{})),
					hwnd:      hwnd,
					dwFlags:   0x00000002 | 0x0000000C, // FLASHW_TRAY | FLASHW_TIMERNOFG
					uCount:    3,
					dwTimeout: 0,
				}
				_, _, _ = procFlashWindowEx.Call(uintptr(unsafe.Pointer(&fi)))

				if showSystemPopup {
					go showWindowsToastPopup(title, body)
				}
			}
		}
	}
}

func showWindowsToastPopup(title, body string) {
	clean := func(s string) string {
		s = strings.ReplaceAll(s, "\r", " ")
		s = strings.ReplaceAll(s, "\n", " ")
		s = strings.ReplaceAll(s, "'", "''")
		if len([]rune(s)) > 120 {
			s = string([]rune(s)[:120]) + "…"
		}
		return s
	}
	t := clean(title)
	b := clean(body)
	if t == "" {
		t = "SuperLink 新消息"
	}

	// Pure Windows PowerShell WinForms NotifyIcon balloon popup (works without MSIX AppID registration!)
	script := fmt.Sprintf(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
$n.BalloonTipTitle = '%s'
$n.BalloonTipText = '%s'
$n.Visible = $true
$n.ShowBalloonTip(4500)
Start-Sleep -Milliseconds 4800
$n.Dispose()
`, t, b)

	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Run()
}
