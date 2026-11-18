// Package apptest holds what the tests of internal/app share. It is test
// code: no package outside test/ may import it, and security_test.go checks
// that.
package apptest

import (
	"context"
	"os"
	"sync"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
)

// Programs are the installed programs a Suggester's Find returns.
var Programs = []harness.Program{
	{Name: "claude", Title: "Claude Code", Provider: "Anthropic", Path: "/bin/claude"},
	{Name: "codex", Title: "Codex", Provider: "OpenAI", Path: "/bin/codex"},
}

// Writer stands in for running a program. It records each call and answers
// with Answer, or Err.
type Writer struct {
	Answer string
	Err    error
	Block  bool // wait until the context is done, then return its error

	mu    sync.Mutex
	Calls []Call
}

// Call is one run of a program, as Writer saw it.
type Call struct {
	Program  harness.Program
	Dir      string
	Request  string
	DirEmpty bool // the working folder existed and was empty when the program started
}

// Write is a Suggester's Write.
func (w *Writer) Write(ctx context.Context, p harness.Program, dir, request string) (string, error) {
	entries, err := os.ReadDir(dir)
	w.mu.Lock()
	w.Calls = append(w.Calls, Call{Program: p, Dir: dir, Request: request, DirEmpty: err == nil && len(entries) == 0})
	w.mu.Unlock()
	if w.Block {
		<-ctx.Done()
		return "", ctx.Err()
	}
	return w.Answer, w.Err
}

// Diff stands in for the repository's StagedDiff.
type Diff struct {
	Patch, Stat string
	Err         error
	Asked       []bool // the stat argument of each call
}

// StagedDiff is a Suggester's Diff.
func (d *Diff) StagedDiff(ctx context.Context, stat bool) ([]byte, error) {
	d.Asked = append(d.Asked, stat)
	if stat {
		return []byte(d.Stat), d.Err
	}
	return []byte(d.Patch), d.Err
}
