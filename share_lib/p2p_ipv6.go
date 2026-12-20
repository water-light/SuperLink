package sharelib

import (
	"net"
	"strings"
)

// detectLocalNetworkAddrs enumerates active non-loopback interfaces and returns:
//   - lanIPv4s: preferred LAN IPv4 addresses (private Wi-Fi/Ethernet first, virtual adapters deprioritized)
//   - publicIPv6s: Global Unicast IPv6 addresses (excluding link-local fe80:: and ULA fc00::/7)
func detectLocalNetworkAddrs() (lanIPv4s []string, publicIPv6s []string) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, nil
	}

	var (
		primaryV4   []string
		secondaryV4 []string
		primaryV6   []string
		secondaryV6 []string
		seenV4      = make(map[string]struct{})
		seenV6      = make(map[string]struct{})
	)

	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		isVirtual := isLikelyVirtualInterface(iface.Name)

		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok || ipNet.IP == nil {
				continue
			}
			ip := ipNet.IP

			if v4 := ip.To4(); v4 != nil {
				if v4.IsLoopback() || v4.IsLinkLocalUnicast() || v4.IsMulticast() || v4.IsUnspecified() {
					continue
				}
				s := v4.String()
				if _, dup := seenV4[s]; dup {
					continue
				}
				seenV4[s] = struct{}{}
				if isVirtual || isCGNATRange(v4) {
					secondaryV4 = append(secondaryV4, s)
				} else {
					primaryV4 = append(primaryV4, s)
				}
				continue
			}

			// Public Global Unicast IPv6 (e.g. 240e:: / 2408:: / 2409:: / 2001::)
			if len(ip) == net.IPv6len &&
				ip.IsGlobalUnicast() &&
				!ip.IsPrivate() &&
				!ip.IsLinkLocalUnicast() &&
				!ip.IsLoopback() &&
				!ip.IsMulticast() &&
				!isTeredoOr6to4(ip) {
				s := ip.String()
				if _, dup := seenV6[s]; dup {
					continue
				}
				seenV6[s] = struct{}{}
				if isVirtual {
					secondaryV6 = append(secondaryV6, s)
				} else {
					primaryV6 = append(primaryV6, s)
				}
			}
		}
	}

	lanIPv4s = append(primaryV4, secondaryV4...)
	publicIPv6s = append(primaryV6, secondaryV6...)

	// CRITICAL for stateful IPv6 SPI firewalls (home routers & 5G):
	// iOS, Android, and Windows often assign BOTH a permanent SLAAC IPv6 and an RFC 4941
	// temporary privacy IPv6, and the OS kernel stamps outbound UDP packets with the temporary
	// address! Query the kernel's preferred outbound IPv6 and put it FIRST so the peer opens
	// its IPv6 firewall pinhole for the exact source IP we reply from.
	if preferredV6 := detectPreferredOutboundIPv6(); preferredV6 != "" {
		reordered := []string{preferredV6}
		for _, ip := range publicIPv6s {
			if ip != preferredV6 {
				reordered = append(reordered, ip)
			}
		}
		publicIPv6s = reordered
	}

	// Keep the list compact (SL2 deflate compresses shared /64 prefixes to ~12 bytes).
	if len(lanIPv4s) > 2 {
		lanIPv4s = lanIPv4s[:2]
	}
	if len(publicIPv6s) > 3 {
		publicIPv6s = publicIPv6s[:3]
	}
	return lanIPv4s, publicIPv6s
}

func detectPreferredOutboundIPv6() string {
	targets := []string{
		"[2400:3200::1]:53",       // AliDNS IPv6 (China)
		"[2606:4700:4700::1111]:53", // Cloudflare IPv6 (Global)
	}
	for _, dst := range targets {
		conn, err := net.Dial("udp6", dst)
		if err != nil {
			continue
		}
		localAddr, ok := conn.LocalAddr().(*net.UDPAddr)
		_ = conn.Close()
		if !ok || localAddr == nil || localAddr.IP == nil {
			continue
		}
		ip := localAddr.IP
		if len(ip) == net.IPv6len &&
			ip.IsGlobalUnicast() &&
			!ip.IsPrivate() &&
			!ip.IsLinkLocalUnicast() &&
			!ip.IsLoopback() &&
			!isTeredoOr6to4(ip) {
			return ip.String()
		}
	}
	return ""
}

func isLikelyVirtualInterface(name string) bool {
	lower := strings.ToLower(name)
	for _, kw := range []string{
		"vmware", "virtualbox", "vbox", "hyper-v", "vethernet", "docker", "br-", "veth",
		"wsl", "tailscale", "zerotier", "utun", "tun", "tap", "wg", "meta", "clash", "mihomo",
	} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func isCGNATRange(ip4 net.IP) bool {
	// 100.64.0.0/10 (RFC 6598 CGNAT, Tailscale, Clash/Mihomo fake-ip TUN)
	return len(ip4) == 4 && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127
}

func isTeredoOr6to4(ip net.IP) bool {
	if len(ip) != net.IPv6len {
		return false
	}
	// Teredo 2001:0000::/32
	if ip[0] == 0x20 && ip[1] == 0x01 && ip[2] == 0x00 && ip[3] == 0x00 {
		return true
	}
	// 6to4 2002::/16
	if ip[0] == 0x20 && ip[1] == 0x02 {
		return true
	}
	return false
}

