//go:build darwin || freebsd || netbsd || openbsd

package sharelib

import "syscall"

const soReusePort = 0x0200

func setReusePort(fd int) error {
	return syscall.SetsockoptInt(fd, syscall.SOL_SOCKET, soReusePort, 1)
}

