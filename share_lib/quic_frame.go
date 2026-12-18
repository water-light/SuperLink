package sharelib

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"

	"google.golang.org/protobuf/proto"
	"share_lib/pb"
)

const (
	quicProtocolVersion uint32 = 1
	maxControlFrameSize uint32 = 16 * 1024 * 1024 // 16 MiB safety cap
)

// writeControlFrame encodes a Protobuf ControlFrame with a 4-byte big-endian length prefix.
func writeControlFrame(w io.Writer, frame *pb.ControlFrame) error {
	if frame == nil {
		return errors.New("control frame must not be nil")
	}
	if frame.Version == 0 {
		frame.Version = quicProtocolVersion
	}
	body, err := proto.Marshal(frame)
	if err != nil {
		return fmt.Errorf("marshal control frame failed: %w", err)
	}
	if uint32(len(body)) > maxControlFrameSize {
		return fmt.Errorf("control frame too large: %d bytes", len(body))
	}

	var hdr [4]byte
	binary.BigEndian.PutUint32(hdr[:], uint32(len(body)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(body) > 0 {
		if _, err := w.Write(body); err != nil {
			return err
		}
	}
	return nil
}

// readControlFrame reads a 4-byte length-prefixed Protobuf ControlFrame from r.
func readControlFrame(r io.Reader) (*pb.ControlFrame, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	frameLen := binary.BigEndian.Uint32(hdr[:])
	if frameLen == 0 || frameLen > maxControlFrameSize {
		return nil, fmt.Errorf("invalid control frame length: %d", frameLen)
	}

	buf := make([]byte, frameLen)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}

	frame := &pb.ControlFrame{}
	if err := proto.Unmarshal(buf, frame); err != nil {
		return nil, fmt.Errorf("unmarshal control frame failed: %w", err)
	}
	return frame, nil
}

