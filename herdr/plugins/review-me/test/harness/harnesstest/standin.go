// Package harnesstest holds what the tests of internal/harness share. It is
// test code: no package outside test/ may import it, and security_test.go
// checks that.
package harnesstest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// StandIn writes an executable shell script called name into dir and returns
// its path. The tests run it in place of claude or codex.
func StandIn(t *testing.T, dir, name, body string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// Recorder is a script body that writes down what the program was given,
// next to log: its arguments separated by NUL bytes (log.args), its input
// (log.stdin), the folder it started in (log.cwd) and its environment
// (log.env). Then it runs then, which prints the answer.
func Recorder(log, then string) string {
	return strings.Join([]string{
		`printf '%s\0' "$@" > '` + log + `.args'`,
		`cat > '` + log + `.stdin'`,
		`pwd -P > '` + log + `.cwd'`,
		`env > '` + log + `.env'`,
		then,
	}, "\n")
}

// Args returns the arguments a Recorder wrote down.
func Args(t *testing.T, log string) []string {
	t.Helper()
	data := Read(t, log+".args")
	return strings.Split(strings.TrimSuffix(data, "\x00"), "\x00")
}

// Read returns a file's content, failing the test if it cannot be read.
func Read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// WaitFor waits up to five seconds for a file to appear and returns its
// content.
func WaitFor(t *testing.T, path string) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(path); err == nil && len(data) > 0 {
			return string(data)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("%s did not appear", path)
	return ""
}
