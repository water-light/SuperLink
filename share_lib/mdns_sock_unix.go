//go:build !windows

package sharelib

import (
	"net"
	"syscall"
)

func setReuseSocketOptions(network, address string, c syscall.RawConn) error {
	var sockErr error
	err := c.Control(func(fd uintptr) {
		sockErr = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_REUSEADDR, 1)
		// Ignore error if the kernel does not support SO_REUSEPORT.
		_ = setReusePort(int(fd))
	})
	if err != nil {
		return err
	}
	return sockErr
}

func configureMulticastSender(conn *net.UDPConn, ifaceIP net.IP) {
	raw, err := conn.SyscallConn()
	if err != nil {
		return
	}
	_ = raw.Control(func(fd uintptr) {
		s := int(fd)
		_ = syscall.SetsockoptInt(s, syscall.IPPROTO_IP, syscall.IP_MULTICAST_TTL, 255)
		_ = syscall.SetsockoptInt(s, syscall.IPPROTO_IP, syscall.IP_MULTICAST_LOOP, 1)
		if v4 := ifaceIP.To4(); v4 != nil && !v4.IsUnspecified() {
			var addr [4]byte
			copy(addr[:], v4)
			_ = syscall.SetsockoptInet4Addr(s, syscall.IPPROTO_IP, syscall.IP_MULTICAST_IF, addr)
		}
	})
}
