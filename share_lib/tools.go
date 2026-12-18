//go:build tools

package sharelib

import (
	// Keep golang.org/x/mobile/bind in go.mod when running `go mod tidy`.
	_ "golang.org/x/mobile/bind"
)

