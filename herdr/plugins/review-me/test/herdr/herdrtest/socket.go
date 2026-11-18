package herdrtest

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// Request is what the fake server saw on one connection.
type Request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// FakeServer listens on a Unix socket the way Herdr does: one JSON line in,
// one JSON line out, then the connection closes. A reply of "" means the
// server stays silent. It is built on raw syscalls so that not even the tests
// import a network package.
func FakeServer(t *testing.T, reply func(Request) string) (socketPath string, seen chan Request) {
	t.Helper()
	// Unix socket paths are limited to about 100 bytes; t.TempDir() is too long on macOS.
	dir, err := os.MkdirTemp("/tmp", "rvw")
	if err != nil {
		t.Fatal(err)
	}
	socketPath = filepath.Join(dir, "s")
	listener, err := syscall.Socket(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Bind(listener, &syscall.SockaddrUnix{Name: socketPath}); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Listen(listener, 8); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		syscall.Close(listener)
		os.RemoveAll(dir)
	})

	seen = make(chan Request, 16)
	go func() {
		for {
			fd, _, err := syscall.Accept(listener)
			if err != nil {
				return
			}
			go func() {
				conn := os.NewFile(uintptr(fd), "conn")
				defer conn.Close()
				line, err := bufio.NewReader(conn).ReadBytes('\n')
				if err != nil {
					return
				}
				var req Request
				if err := json.Unmarshal(line, &req); err != nil {
					return
				}
				seen <- req
				if answer := reply(req); answer != "" {
					conn.WriteString(answer + "\n")
					return
				}
				time.Sleep(2 * time.Second) // silent server: hold the connection open
			}()
		}
	}()
	return socketPath, seen
}
