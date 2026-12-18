package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
)

// buildImagePreviewDataURL reads a received image file (up to 4 MiB) and returns a data URL
// for instant thumbnail rendering in the desktop WebView.
func buildImagePreviewDataURL(filePath string, mimeType string) string {
	info, err := os.Stat(filePath)
	if err != nil || info.Size() <= 0 || info.Size() > 4*1024*1024 {
		return ""
	}
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return ""
	}
	mime := strings.TrimSpace(mimeType)
	if !strings.HasPrefix(strings.ToLower(mime), "image/") {
		switch strings.ToLower(filepath.Ext(filePath)) {
		case ".png":
			mime = "image/png"
		case ".jpg", ".jpeg":
			mime = "image/jpeg"
		case ".gif":
			mime = "image/gif"
		case ".webp":
			mime = "image/webp"
		case ".bmp":
			mime = "image/bmp"
		default:
			mime = "image/png"
		}
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

