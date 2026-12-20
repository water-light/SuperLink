package sharelib

import (
	"bufio"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type upnpPortMapping struct {
	controlURL   string
	serviceType  string
	externalIP   string
	externalPort int
	internalIP   string
	internalPort int
}

const (
	ssdpMulticastAddr = "239.255.255.250:1900"
	upnpLeaseSeconds  = 1800 // 30 minutes
)

// tryUPnPPortMap discovers a UPnP IGD router via SSDP M-SEARCH and maps UDP internalPort -> internalPort.
// Returns nil, err quickly if the router doesn't support UPnP or times out.
func tryUPnPPortMap(ctx context.Context, internalIP string, internalPort int) (*upnpPortMapping, error) {
	if internalIP == "" || internalPort <= 0 {
		return nil, errors.New("invalid internal endpoint for UPnP")
	}

	location, err := discoverUPnPIGDLocation(ctx)
	if err != nil {
		return nil, err
	}

	controlURL, serviceType, err := resolveUPnPControlURL(ctx, location)
	if err != nil {
		return nil, err
	}

	extIP, err := upnpGetExternalIP(ctx, controlURL, serviceType)
	if err != nil || extIP == "" {
		return nil, fmt.Errorf("upnp GetExternalIPAddress failed: %w", err)
	}

	if err := upnpAddPortMapping(ctx, controlURL, serviceType, internalIP, internalPort, internalPort, upnpLeaseSeconds); err != nil {
		return nil, fmt.Errorf("upnp AddPortMapping failed: %w", err)
	}

	return &upnpPortMapping{
		controlURL:   controlURL,
		serviceType:  serviceType,
		externalIP:   extIP,
		externalPort: internalPort,
		internalIP:   internalIP,
		internalPort: internalPort,
	}, nil
}

func (m *upnpPortMapping) Delete(ctx context.Context) error {
	if m == nil || m.controlURL == "" || m.serviceType == "" {
		return nil
	}
	body := fmt.Sprintf(`<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:DeletePortMapping xmlns:u="%s">
      <NewRemoteHost></NewRemoteHost>
      <NewExternalPort>%d</NewExternalPort>
      <NewProtocol>UDP</NewProtocol>
    </u:DeletePortMapping>
  </s:Body>
</s:Envelope>`, m.serviceType, m.externalPort)

	_, err := sendUPnPSOAP(ctx, m.controlURL, m.serviceType, "DeletePortMapping", body)
	return err
}

func discoverUPnPIGDLocation(ctx context.Context) (string, error) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		return "", err
	}
	defer func() { _ = conn.Close() }()

	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(1500 * time.Millisecond)
	}
	_ = conn.SetDeadline(deadline)

	dst, err := net.ResolveUDPAddr("udp4", ssdpMulticastAddr)
	if err != nil {
		return "", err
	}

	targets := []string{
		"urn:schemas-upnp-org:device:InternetGatewayDevice:1",
		"urn:schemas-upnp-org:device:InternetGatewayDevice:2",
		"urn:schemas-upnp-org:service:WANIPConnection:1",
		"urn:schemas-upnp-org:service:WANPPPConnection:1",
	}
	for _, st := range targets {
		req := fmt.Sprintf("M-SEARCH * HTTP/1.1\r\nHOST: %s\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: %s\r\n\r\n", ssdpMulticastAddr, st)
		_, _ = conn.WriteToUDP([]byte(req), dst)
	}

	buf := make([]byte, 4096)
	for {
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			return "", err
		}
		scanner := bufio.NewScanner(bytes.NewReader(buf[:n]))
		for scanner.Scan() {
			line := scanner.Text()
			if len(line) > 9 && strings.EqualFold(line[:9], "LOCATION:") {
				loc := strings.TrimSpace(line[9:])
				if strings.HasPrefix(loc, "http://") || strings.HasPrefix(loc, "https://") {
					return loc, nil
				}
			}
		}
	}
}

type upnpRootDesc struct {
	Device upnpDevice `xml:"device"`
}

type upnpDevice struct {
	Services []upnpService `xml:"serviceList>service"`
	Devices  []upnpDevice  `xml:"deviceList>device"`
}

type upnpService struct {
	ServiceType string `xml:"serviceType"`
	ControlURL  string `xml:"controlURL"`
}

func findWANService(d upnpDevice) (string, string) {
	for _, s := range d.Services {
		st := strings.TrimSpace(s.ServiceType)
		if strings.Contains(st, "WANIPConnection") || strings.Contains(st, "WANPPPConnection") {
			return strings.TrimSpace(s.ControlURL), st
		}
	}
	for _, child := range d.Devices {
		if ctrl, st := findWANService(child); ctrl != "" {
			return ctrl, st
		}
	}
	return "", ""
}

func resolveUPnPControlURL(ctx context.Context, location string) (string, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, location, nil)
	if err != nil {
		return "", "", err
	}
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return "", "", err
	}

	var desc upnpRootDesc
	if err := xml.Unmarshal(raw, &desc); err != nil {
		return "", "", err
	}
	ctrlPath, serviceType := findWANService(desc.Device)
	if ctrlPath == "" || serviceType == "" {
		return "", "", errors.New("upnp device has no WANIPConnection/WANPPPConnection service")
	}

	baseURL, err := url.Parse(location)
	if err != nil {
		return "", "", err
	}
	relURL, err := url.Parse(ctrlPath)
	if err != nil {
		return "", "", err
	}
	return baseURL.ResolveReference(relURL).String(), serviceType, nil
}

func upnpGetExternalIP(ctx context.Context, controlURL, serviceType string) (string, error) {
	body := fmt.Sprintf(`<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:GetExternalIPAddress xmlns:u="%s"></u:GetExternalIPAddress>
  </s:Body>
</s:Envelope>`, serviceType)

	respBody, err := sendUPnPSOAP(ctx, controlURL, serviceType, "GetExternalIPAddress", body)
	if err != nil {
		return "", err
	}

	const openTag = "<NewExternalIPAddress>"
	const closeTag = "</NewExternalIPAddress>"
	s := string(respBody)
	start := strings.Index(s, openTag)
	if start < 0 {
		return "", errors.New("external IP tag missing in UPnP response")
	}
	s = s[start+len(openTag):]
	end := strings.Index(s, closeTag)
	if end < 0 {
		return "", errors.New("malformed external IP tag in UPnP response")
	}
	ipStr := strings.TrimSpace(s[:end])
	ip := net.ParseIP(ipStr)
	if ip == nil || ip.IsUnspecified() || ip.IsPrivate() || ip.IsLoopback() {
		return "", fmt.Errorf("non-public UPnP external IP: %s", ipStr)
	}
	return ip.String(), nil
}

func upnpAddPortMapping(ctx context.Context, controlURL, serviceType, internalIP string, internalPort, externalPort, leaseSec int) error {
	body := fmt.Sprintf(`<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:AddPortMapping xmlns:u="%s">
      <NewRemoteHost></NewRemoteHost>
      <NewExternalPort>%d</NewExternalPort>
      <NewProtocol>UDP</NewProtocol>
      <NewInternalPort>%d</NewInternalPort>
      <NewInternalClient>%s</NewInternalClient>
      <NewEnabled>1</NewEnabled>
      <NewPortMappingDescription>SuperLink QUIC P2P</NewPortMappingDescription>
      <NewLeaseDuration>%d</NewLeaseDuration>
    </u:AddPortMapping>
  </s:Body>
</s:Envelope>`, serviceType, externalPort, internalPort, internalIP, leaseSec)

	_, err := sendUPnPSOAP(ctx, controlURL, serviceType, "AddPortMapping", body)
	return err
}

func sendUPnPSOAP(ctx context.Context, controlURL, serviceType, action, body string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, controlURL, strings.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	req.Header.Set("SOAPAction", fmt.Sprintf(`"%s#%s"`, serviceType, action))

	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("UPnP %s HTTP %d", action, resp.StatusCode)
	}
	return raw, nil
}

