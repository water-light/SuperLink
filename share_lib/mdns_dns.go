package sharelib

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"strings"
)

const (
	dnsTypeA    uint16 = 1
	dnsTypePTR  uint16 = 12
	dnsTypeTXT  uint16 = 16
	dnsTypeAAAA uint16 = 28
	dnsTypeSRV  uint16 = 33
	dnsTypeANY  uint16 = 255

	dnsClassIN         uint16 = 1
	dnsClassCacheFlush uint16 = 0x8000
	dnsClassQU         uint16 = 0x8000

	dnsFlagResponse uint16 = 0x8400 // QR=1, AA=1
)

type dnsHeader struct {
	ID      uint16
	Flags   uint16
	QDCount uint16
	ANCount uint16
	NSCount uint16
	ARCount uint16
}

type dnsQuestion struct {
	Name  string
	Type  uint16
	Class uint16
}

type dnsResourceRecord struct {
	Name       string
	Type       uint16
	Class      uint16
	CacheFlush bool
	TTL        uint32
	RData      []byte

	// Parsed fields for convenience during decoding.
	PTRTarget string
	SRVPort   uint16
	SRVTarget string
	TXT       []string
	IPv4      net.IP
}

type dnsMessage struct {
	Header      dnsHeader
	Questions   []dnsQuestion
	Answers     []dnsResourceRecord
	Authorities []dnsResourceRecord
	Additionals []dnsResourceRecord
}

func normalizeDomainName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return ""
	}
	if !strings.HasSuffix(trimmed, ".") {
		trimmed += "."
	}
	return trimmed
}

func appendDNSName(buf []byte, name string) ([]byte, error) {
	name = strings.TrimSuffix(strings.TrimSpace(name), ".")
	if name == "" {
		return append(buf, 0), nil
	}
	labels := strings.Split(name, ".")
	for _, label := range labels {
		if len(label) == 0 {
			continue
		}
		if len(label) > 63 {
			return nil, fmt.Errorf("dns label too long: %q", label)
		}
		buf = append(buf, byte(len(label)))
		buf = append(buf, label...)
	}
	buf = append(buf, 0)
	return buf, nil
}

func decodeDNSName(msg []byte, offset int) (string, int, error) {
	if offset < 0 || offset >= len(msg) {
		return "", 0, errors.New("dns name offset out of bounds")
	}

	var labels []string
	curr := offset
	nextOffset := 0
	jumped := false
	jumps := 0

	for {
		if curr >= len(msg) {
			return "", 0, errors.New("dns name truncated")
		}
		length := int(msg[curr])
		if length == 0 {
			if !jumped {
				nextOffset = curr + 1
			}
			break
		}

		// Compression pointer: top two bits are 11 (0xC0)
		if length&0xC0 == 0xC0 {
			if curr+1 >= len(msg) {
				return "", 0, errors.New("dns compression pointer truncated")
			}
			ptr := int(binary.BigEndian.Uint16(msg[curr:curr+2]) & 0x3FFF)
			if ptr >= len(msg) {
				return "", 0, errors.New("dns compression pointer out of bounds")
			}
			if !jumped {
				nextOffset = curr + 2
				jumped = true
			}
			curr = ptr
			jumps++
			if jumps > 32 {
				return "", 0, errors.New("dns compression pointer loop")
			}
			continue
		}

		if length&0xC0 != 0 {
			return "", 0, errors.New("unsupported dns label type")
		}

		curr++
		if curr+length > len(msg) {
			return "", 0, errors.New("dns label truncated")
		}
		labels = append(labels, string(msg[curr:curr+length]))
		curr += length
	}

	if len(labels) == 0 {
		return ".", nextOffset, nil
	}
	return strings.Join(labels, ".") + ".", nextOffset, nil
}

func encodePTRRData(target string) ([]byte, error) {
	return appendDNSName(nil, target)
}

func encodeSRVRData(priority, weight, port uint16, target string) ([]byte, error) {
	buf := make([]byte, 6, 6+len(target)+2)
	binary.BigEndian.PutUint16(buf[0:2], priority)
	binary.BigEndian.PutUint16(buf[2:4], weight)
	binary.BigEndian.PutUint16(buf[4:6], port)
	return appendDNSName(buf, target)
}

func encodeTXTRData(entries []string) []byte {
	if len(entries) == 0 {
		return []byte{0}
	}
	var buf []byte
	for _, entry := range entries {
		if len(entry) > 255 {
			entry = entry[:255]
		}
		buf = append(buf, byte(len(entry)))
		buf = append(buf, entry...)
	}
	return buf
}

func decodeTXTRData(rdata []byte) []string {
	var out []string
	i := 0
	for i < len(rdata) {
		n := int(rdata[i])
		i++
		if n == 0 {
			continue
		}
		if i+n > len(rdata) {
			break
		}
		out = append(out, string(rdata[i:i+n]))
		i += n
	}
	return out
}

func packDNSMessage(msg *dnsMessage) ([]byte, error) {
	buf := make([]byte, 12, 512)
	binary.BigEndian.PutUint16(buf[0:2], msg.Header.ID)
	binary.BigEndian.PutUint16(buf[2:4], msg.Header.Flags)
	binary.BigEndian.PutUint16(buf[4:6], uint16(len(msg.Questions)))
	binary.BigEndian.PutUint16(buf[6:8], uint16(len(msg.Answers)))
	binary.BigEndian.PutUint16(buf[8:10], uint16(len(msg.Authorities)))
	binary.BigEndian.PutUint16(buf[10:12], uint16(len(msg.Additionals)))

	var err error
	for _, q := range msg.Questions {
		buf, err = appendDNSName(buf, q.Name)
		if err != nil {
			return nil, err
		}
		buf = binary.BigEndian.AppendUint16(buf, q.Type)
		buf = binary.BigEndian.AppendUint16(buf, q.Class)
	}

	writeRR := func(rr dnsResourceRecord) error {
		buf, err = appendDNSName(buf, rr.Name)
		if err != nil {
			return err
		}
		cls := rr.Class
		if rr.CacheFlush {
			cls |= dnsClassCacheFlush
		}
		buf = binary.BigEndian.AppendUint16(buf, rr.Type)
		buf = binary.BigEndian.AppendUint16(buf, cls)
		buf = binary.BigEndian.AppendUint32(buf, rr.TTL)
		buf = binary.BigEndian.AppendUint16(buf, uint16(len(rr.RData)))
		buf = append(buf, rr.RData...)
		return nil
	}

	for _, rr := range msg.Answers {
		if err := writeRR(rr); err != nil {
			return nil, err
		}
	}
	for _, rr := range msg.Authorities {
		if err := writeRR(rr); err != nil {
			return nil, err
		}
	}
	for _, rr := range msg.Additionals {
		if err := writeRR(rr); err != nil {
			return nil, err
		}
	}

	return buf, nil
}

func unpackDNSMessage(raw []byte) (*dnsMessage, error) {
	if len(raw) < 12 {
		return nil, errors.New("dns packet too short")
	}

	msg := &dnsMessage{
		Header: dnsHeader{
			ID:      binary.BigEndian.Uint16(raw[0:2]),
			Flags:   binary.BigEndian.Uint16(raw[2:4]),
			QDCount: binary.BigEndian.Uint16(raw[4:6]),
			ANCount: binary.BigEndian.Uint16(raw[6:8]),
			NSCount: binary.BigEndian.Uint16(raw[8:10]),
			ARCount: binary.BigEndian.Uint16(raw[10:12]),
		},
	}

	offset := 12
	for i := 0; i < int(msg.Header.QDCount); i++ {
		name, next, err := decodeDNSName(raw, offset)
		if err != nil {
			return nil, err
		}
		if next+4 > len(raw) {
			return nil, errors.New("dns question truncated")
		}
		msg.Questions = append(msg.Questions, dnsQuestion{
			Name:  name,
			Type:  binary.BigEndian.Uint16(raw[next : next+2]),
			Class: binary.BigEndian.Uint16(raw[next+2 : next+4]),
		})
		offset = next + 4
	}

	readSection := func(count uint16) ([]dnsResourceRecord, error) {
		if count == 0 {
			return nil, nil
		}
		records := make([]dnsResourceRecord, 0, count)
		for i := 0; i < int(count); i++ {
			name, next, err := decodeDNSName(raw, offset)
			if err != nil {
				return nil, err
			}
			if next+10 > len(raw) {
				return nil, errors.New("dns resource record header truncated")
			}
			rrType := binary.BigEndian.Uint16(raw[next : next+2])
			rawClass := binary.BigEndian.Uint16(raw[next+2 : next+4])
			ttl := binary.BigEndian.Uint32(raw[next+4 : next+8])
			rdLen := int(binary.BigEndian.Uint16(raw[next+8 : next+10]))
			rdataStart := next + 10
			rdataEnd := rdataStart + rdLen
			if rdataEnd > len(raw) {
				return nil, errors.New("dns resource record rdata truncated")
			}

			rr := dnsResourceRecord{
				Name:       name,
				Type:       rrType,
				Class:      rawClass & 0x7FFF,
				CacheFlush: (rawClass & dnsClassCacheFlush) != 0,
				TTL:        ttl,
				RData:      raw[rdataStart:rdataEnd],
			}

			switch rrType {
			case dnsTypePTR:
				if target, _, err := decodeDNSName(raw, rdataStart); err == nil {
					rr.PTRTarget = target
				}
			case dnsTypeSRV:
				if rdLen >= 6 {
					rr.SRVPort = binary.BigEndian.Uint16(raw[rdataStart+4 : rdataStart+6])
					if target, _, err := decodeDNSName(raw, rdataStart+6); err == nil {
						rr.SRVTarget = target
					}
				}
			case dnsTypeTXT:
				rr.TXT = decodeTXTRData(rr.RData)
			case dnsTypeA:
				if rdLen == 4 {
					ip := make(net.IP, 4)
					copy(ip, raw[rdataStart:rdataEnd])
					rr.IPv4 = ip
				}
			}

			records = append(records, rr)
			offset = rdataEnd
		}
		return records, nil
	}

	var err error
	if msg.Answers, err = readSection(msg.Header.ANCount); err != nil {
		return nil, err
	}
	if msg.Authorities, err = readSection(msg.Header.NSCount); err != nil {
		return nil, err
	}
	if msg.Additionals, err = readSection(msg.Header.ARCount); err != nil {
		return nil, err
	}

	return msg, nil
}

