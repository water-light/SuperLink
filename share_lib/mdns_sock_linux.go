//go:build linux || android

package sharelib

import "syscall"

const soReusePort = 15

func setReusePort(fd int) error {
	return syscall.SetsockoptInt(fd, syscall.SOL_SOCKET, soReusePort, 1)
}

