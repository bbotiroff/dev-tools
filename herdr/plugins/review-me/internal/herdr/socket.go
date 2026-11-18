//go:build darwin || linux

// Package herdr talks to the running Herdr server over its local Unix domain
// socket: one newline-delimited JSON request per connection.
//
// The socket is opened with raw AF_UNIX syscalls rather than the net package,
// so that no network-capable package is linked into the plugin. This is the
// only place in the module that opens a socket; security_test.go enforces it.
package herdr

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"syscall"
	"time"
)

const (
	defaultTimeout   = 5 * time.Second
	maxResponseBytes = 16 << 20
)

// Client sends requests to one Herdr server.
type Client struct {
	SocketPath string
	Timeout    time.Duration // per connection; zero means the default
}

// ErrNotAllowed means a request was refused here, before anything was sent.
var ErrNotAllowed = errors.New("this request to Herdr is not allowed")

// requests is every request the plugin may send to Herdr. Call refuses
// anything else, so this list, and not a reading of the code, is what bounds
// what the plugin can do there. Each one reads state, or opens, focuses or
// closes the plugin's own pane, except pane.send_input, which pastes the
// reviewer's comments into an agent's input and submits nothing.
//
// Deliberately absent: agent.prompt, which submits to an agent (a commit
// message is written by a program the plugin runs itself, see
// internal/harness), everything that presses keys (agent.send_keys,
// pane.send_keys, pane.run), and pane.send_text, which types text so that
// each line break acts as Enter.
var requests = map[string]bool{
	"agent.get": true, "agent.list": true,
	"pane.get": true, "pane.list": true, "pane.process_info": true, "pane.send_input": true,
	"plugin.pane.close": true, "plugin.pane.focus": true, "plugin.pane.open": true,
}

// AllowedRequests lists, in order, the requests Call will send.
func AllowedRequests() []string {
	names := make([]string, 0, len(requests))
	for name := range requests {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// Error is an error reported by Herdr itself, as opposed to a transport failure.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return "herdr: " + e.Code + ": " + e.Message }

// FromEnv builds a client from the environment Herdr gives plugin commands.
func FromEnv(getenv func(string) string) (*Client, error) {
	path := getenv("HERDR_SOCKET_PATH")
	if path == "" {
		return nil, errors.New("HERDR_SOCKET_PATH is not set; this command must be run by Herdr")
	}
	return &Client{SocketPath: path, Timeout: defaultTimeout}, nil
}

// Call sends one request and decodes its result into result (which may be nil).
// A failure reported by Herdr is returned as *Error.
func (c *Client) Call(method string, params, result any) error {
	if !requests[method] {
		return fmt.Errorf("%w: %q", ErrNotAllowed, method)
	}
	if params == nil {
		params = struct{}{}
	}
	line, err := json.Marshal(struct {
		ID     string `json:"id"`
		Method string `json:"method"`
		Params any    `json:"params"`
	}{"review-me", method, params})
	if err != nil {
		return fmt.Errorf("herdr %s: encode request: %w", method, err)
	}

	conn, err := c.dial()
	if err != nil {
		return err
	}
	defer conn.Close()

	if _, err := conn.Write(append(line, '\n')); err != nil {
		return fmt.Errorf("herdr %s: write: %w", method, c.describe(err))
	}
	reply, err := bufio.NewReader(io.LimitReader(conn, maxResponseBytes)).ReadBytes('\n')
	if err != nil {
		return fmt.Errorf("herdr %s: read: %w", method, c.describe(err))
	}

	var envelope struct {
		Result json.RawMessage `json:"result"`
		Error  *Error          `json:"error"`
	}
	if err := json.Unmarshal(reply, &envelope); err != nil {
		return fmt.Errorf("herdr %s: decode response: %w", method, err)
	}
	if envelope.Error != nil {
		return envelope.Error
	}
	if result == nil {
		return nil
	}
	if err := json.Unmarshal(envelope.Result, result); err != nil {
		return fmt.Errorf("herdr %s: decode result: %w", method, err)
	}
	return nil
}

func (c *Client) timeout() time.Duration {
	if c.Timeout > 0 {
		return c.Timeout
	}
	return defaultTimeout
}

// describe turns the EAGAIN a socket timeout produces into a readable error.
func (c *Client) describe(err error) error {
	if errors.Is(err, syscall.EAGAIN) {
		return fmt.Errorf("no response within %v", c.timeout())
	}
	return err
}

// dial opens a blocking AF_UNIX stream socket with send and receive timeouts.
func (c *Client) dial() (*os.File, error) {
	// ForkLock keeps a concurrently started child process (git) from
	// inheriting the descriptor before it is marked close-on-exec.
	syscall.ForkLock.RLock()
	fd, err := syscall.Socket(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err == nil {
		syscall.CloseOnExec(fd)
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return nil, fmt.Errorf("herdr: socket: %w", err)
	}

	timeout := syscall.NsecToTimeval(c.timeout().Nanoseconds())
	for _, option := range []int{syscall.SO_RCVTIMEO, syscall.SO_SNDTIMEO} {
		if err := syscall.SetsockoptTimeval(fd, syscall.SOL_SOCKET, option, &timeout); err != nil {
			syscall.Close(fd)
			return nil, fmt.Errorf("herdr: set socket timeout: %w", err)
		}
	}
	if err := syscall.Connect(fd, &syscall.SockaddrUnix{Name: c.SocketPath}); err != nil {
		syscall.Close(fd)
		return nil, fmt.Errorf("herdr: connect to %s: %w", c.SocketPath, err)
	}
	return os.NewFile(uintptr(fd), "herdr-socket"), nil
}
