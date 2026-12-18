package sharelib

import (
	"context"
	"net"
	"strings"
)

const (
	mdnsMulticastIPv4 = "224.0.0.251"
	mdnsPort          = 5353
)

var mdnsGroupAddr = &net.UDPAddr{
	IP:   net.IPv4(224, 0, 0, 251),
	Port: mdnsPort,
}

type mdnsSocketSet struct {
	listeners []*net.UDPConn
	senders   []*net.UDPConn
}

func (s *mdnsSocketSet) close() {
	for _, c := range s.listeners {
		_ = c.Close()
	}
	for _, c := range s.senders {
		_ = c.Close()
	}
	s.listeners = nil
	s.senders = nil
}

// isUsableLANIPv4 checks whether ip is a non-loopback, non-link-local IPv4 address.
func isUsableLANIPv4(ip net.IP) bool {
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	if v4.IsLoopback() || v4.IsUnspecified() || v4.IsMulticast() || v4.IsLinkLocalUnicast() {
		return false
	}
	return true
}

// resolveLocalIPv4 determines the best local LAN IPv4 address.
// If hintIP is a valid IPv4 address (e.g. passed from Android ConnectivityManager), it is preferred.
func resolveLocalIPv4(hintIP string) net.IP {
	if trimmed := strings.TrimSpace(hintIP); trimmed != "" {
		if ip := net.ParseIP(trimmed); ip != nil {
			if v4 := ip.To4(); v4 != nil && !v4.IsUnspecified() {
				return v4
			}
		}
	}

	// Strategy 1: UDP dial trick (does not send packets, works even when net.Interfaces() is restricted on Android 11+).
	// Try 8.8.8.8:80 first to pick the primary LAN/Wi-Fi interface rather than virtual adapters (e.g. WSL).
	if conn, err := net.Dial("udp4", "8.8.8.8:80"); err == nil {
		if localAddr, ok := conn.LocalAddr().(*net.UDPAddr); ok && isUsableLANIPv4(localAddr.IP) {
			ip := make(net.IP, 4)
			copy(ip, localAddr.IP.To4())
			_ = conn.Close()
			return ip
		}
		_ = conn.Close()
	}

	if conn, err := net.Dial("udp4", "224.0.0.251:5353"); err == nil {
		if localAddr, ok := conn.LocalAddr().(*net.UDPAddr); ok && isUsableLANIPv4(localAddr.IP) {
			ip := make(net.IP, 4)
			copy(ip, localAddr.IP.To4())
			_ = conn.Close()
			return ip
		}
		_ = conn.Close()
	}

	// Strategy 2: Enumerate interfaces (works on desktop OS and Android < 11).
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, err := iface.Addrs()
			if err != nil {
				continue
			}
			for _, addr := range addrs {
				var ip net.IP
				switch v := addr.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				if isUsableLANIPv4(ip) {
					out := make(net.IP, 4)
					copy(out, ip.To4())
					return out
				}
			}
		}
	}

	return net.IPv4(127, 0, 0, 1)
}

// openMDNSSockets opens multicast UDP listeners on 224.0.0.251:5353 and UDP sender sockets.
// It tolerates net.Interfaces() failures (common on Android 11+ due to SELinux netlink restrictions)
// by falling back to nil interface (default route interface) and hintIP.
func openMDNSSockets(hintIP string) (*mdnsSocketSet, error) {
	set := &mdnsSocketSet{}
	seenSenderIPs := map[string]bool{}

	if ifaces, err := net.Interfaces(); err == nil {
		for i := range ifaces {
			iface := ifaces[i]
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagMulticast == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, err := iface.Addrs()
			if err != nil {
				continue
			}
			var ifaceIPv4 net.IP
			for _, addr := range addrs {
				var ip net.IP
				switch v := addr.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				if isUsableLANIPv4(ip) {
					ifaceIPv4 = ip.To4()
					break
				}
			}
			if ifaceIPv4 == nil {
				continue
			}

			if lc, err := net.ListenMulticastUDP("udp4", &iface, mdnsGroupAddr); err == nil {
				_ = lc.SetReadBuffer(65536)
				set.listeners = append(set.listeners, lc)
			}

			ipStr := ifaceIPv4.String()
			if !seenSenderIPs[ipStr] {
				if sc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: ifaceIPv4, Port: 0}); err == nil {
					configureMulticastSender(sc, ifaceIPv4)
					seenSenderIPs[ipStr] = true
					set.senders = append(set.senders, sc)
				}
			}
		}
	}

	// Fallback for Android 11+ (where net.Interfaces() fails) or single-interface systems:
	// Passing nil as interface lets the OS join 224.0.0.251 on the default multicast interface.
	if len(set.listeners) == 0 {
		if lc, err := net.ListenMulticastUDP("udp4", nil, mdnsGroupAddr); err == nil {
			_ = lc.SetReadBuffer(65536)
			set.listeners = append(set.listeners, lc)
		} else {
			// Last-resort fallback: bind :5353 with SO_REUSEADDR/SO_REUSEPORT via ListenConfig.
			lcCfg := net.ListenConfig{Control: setReuseSocketOptions}
			if pc, err2 := lcCfg.ListenPacket(context.Background(), "udp4", ":5353"); err2 == nil {
				if uc, ok := pc.(*net.UDPConn); ok {
					set.listeners = append(set.listeners, uc)
				} else {
					_ = pc.Close()
				}
			}
		}
	}

	// Ensure hintIP (e.g. Wi-Fi IP from Android Java) has a sender socket if not already present.
	if trimmed := strings.TrimSpace(hintIP); trimmed != "" {
		if ip := net.ParseIP(trimmed); ip != nil && isUsableLANIPv4(ip) {
			v4 := ip.To4()
			if !seenSenderIPs[v4.String()] {
				if sc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: v4, Port: 0}); err == nil {
					configureMulticastSender(sc, v4)
					seenSenderIPs[v4.String()] = true
					set.senders = append(set.senders, sc)
				}
			}
		}
	}

	// Always ensure at least one sender socket exists.
	if len(set.senders) == 0 {
		sc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
		if err != nil {
			set.close()
			return nil, err
		}
		configureMulticastSender(sc, nil)
		set.senders = append(set.senders, sc)
	}

	return set, nil
}
