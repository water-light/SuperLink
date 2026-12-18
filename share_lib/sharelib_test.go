package sharelib

import "testing"

type mockListener struct {
	lastMsg  string
	lastCode int
	lastErr  string
}

func (m *mockListener) OnMessage(msg string) {
	m.lastMsg = msg
}

func (m *mockListener) OnError(code int, message string) {
	m.lastCode = code
	m.lastErr = message
}

func TestVersion(t *testing.T) {
	if got := Version(); got == "" {
		t.Fatal("Version() returned empty string")
	}
}

func TestGreet(t *testing.T) {
	got := Greet("Gomobile")
	if got == "" {
		t.Fatal("Greet() returned empty string")
	}
	if gotDefault := Greet("   "); gotDefault == "" {
		t.Fatal("Greet() with blank name returned empty string")
	}
}

func TestClientEcho(t *testing.T) {
	client := NewClient("https://example.com")
	listener := &mockListener{}
	client.SetListener(listener)

	resp, err := client.Echo([]byte("ping"))
	if err != nil {
		t.Fatalf("Echo() unexpected error: %v", err)
	}
	want := "[https://example.com] ping"
	if string(resp) != want {
		t.Fatalf("Echo() = %q, want %q", string(resp), want)
	}
	if listener.lastMsg != want {
		t.Fatalf("listener.lastMsg = %q, want %q", listener.lastMsg, want)
	}

	if _, err := client.Echo(nil); err == nil {
		t.Fatal("Echo(nil) expected error, got nil")
	}
	if listener.lastCode != 400 {
		t.Fatalf("listener.lastCode = %d, want 400", listener.lastCode)
	}
}

