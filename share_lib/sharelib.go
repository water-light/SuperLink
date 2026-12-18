package sharelib

import (
	"errors"
	"fmt"
	"strings"
)

const version = "0.1.0"

// Version returns the current library version.
func Version() string {
	return version
}

// Greet returns a greeting message for the given name.
func Greet(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		trimmed = "World"
	}
	return fmt.Sprintf("Hello, %s! (from gomobile sharelib v%s)", trimmed, version)
}

// EventListener defines a callback interface that Android (Java/Kotlin) or iOS (Swift/ObjC)
// can implement and pass into Go.
type EventListener interface {
	OnMessage(msg string)
	OnError(code int, message string)
}

// Client is an example stateful object exported to mobile platforms.
type Client struct {
	endpoint string
	listener EventListener
}

// NewClient creates a new Client instance.
func NewClient(endpoint string) *Client {
	return &Client{
		endpoint: strings.TrimSpace(endpoint),
	}
}

// SetListener registers a native callback listener.
func (c *Client) SetListener(listener EventListener) {
	c.listener = listener
}

// Endpoint returns the configured endpoint.
func (c *Client) Endpoint() string {
	return c.endpoint
}

// Echo processes a payload, notifies the listener if attached, and returns a response.
func (c *Client) Echo(payload []byte) ([]byte, error) {
	if len(payload) == 0 {
		err := errors.New("payload must not be empty")
		if c.listener != nil {
			c.listener.OnError(400, err.Error())
		}
		return nil, err
	}

	reply := fmt.Sprintf("[%s] %s", c.endpoint, string(payload))
	if c.listener != nil {
		c.listener.OnMessage(reply)
	}
	return []byte(reply), nil
}

