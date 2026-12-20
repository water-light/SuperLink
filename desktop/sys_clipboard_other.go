//go:build !windows

package main

import (
	"errors"
	"net/url"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func getClipboardSequenceNumber() uint32 {
	return 0
}

func readSystemClipboardText() (string, error) {
	if runtime.GOOS == "darwin" {
		out, err := exec.Command("pbpaste").Output()
		return string(out), err
	}
	return "", nil
}

func writeSystemClipboardText(text string) error {
	if runtime.GOOS == "darwin" {
		cmd := exec.Command("pbcopy")
		cmd.Stdin = strings.NewReader(text)
		return cmd.Run()
	}
	return nil
}

func writeSystemClipboardFile(filePath string, isImage bool) (bool, bool, error) {
	return false, false, nil
}

func openURLInBrowser(rawURL string) error {
	cleaned := strings.TrimSpace(rawURL)
	parsed, err := url.Parse(cleaned)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return errors.New("only http/https URLs are supported")
	}
	if runtime.GOOS == "darwin" {
		return exec.Command("open", cleaned).Start()
	}
	return exec.Command("xdg-open", cleaned).Start()
}

func revealFileInExplorer(filePath string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", "-R", filePath).Start()
	}
	return exec.Command("xdg-open", filepath.Dir(filePath)).Start()
}

func openLocalFile(filePath string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", filePath).Start()
	}
	return exec.Command("xdg-open", filePath).Start()
}

func readSystemClipboardFiles() ([]string, error) {
	return nil, nil
}

func notifyDesktopSystem(title, body string, playSound bool, showSystemPopup bool) {
	// No-op on non-Windows platforms
}

