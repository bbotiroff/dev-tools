package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

var (
	// ErrNothingStaged means there is no staged change to write a message for.
	ErrNothingStaged = errors.New("nothing is staged")
	// ErrNoSuggestion means the program answered with nothing usable.
	ErrNoSuggestion = errors.New("no usable message")
)

const (
	// suggestWait is how long the program has to answer.
	suggestWait = 3 * time.Minute
	// maxRequestDiff is how much of the staged diff is sent. Past it, the
	// request sends git's summary of the staged files and the diff's start.
	maxRequestDiff = 100 << 10
	// maxSuggestedLines is the longest message taken. A longer one would be
	// read by nobody.
	maxSuggestedLines = 100
	// chosenFile, in the data folder, names the program you picked.
	chosenFile = "commit-program"
)

// instructions open every request. They are fixed: nothing from the
// repository but the staged diff is ever in a request.
const instructions = "Write a git commit message for the staged changes below. First line: a summary of at most 72 characters. " +
	"Then, if useful, a blank line and a short body. Reply with the message only: no preamble, no code fences."

// Suggester has the program you picked write a commit message for what is
// staged. It runs it only when asked, which the pane does after C and y.
type Suggester struct {
	DataRoot string // the plugin's data folder; "" when the pane was started by hand
	// Diff returns the staged diff, or with stat git's summary of it: the
	// repository's StagedDiff.
	Diff func(ctx context.Context, stat bool) ([]byte, error)
	// Find lists the installed programs; nil means harness.Find.
	Find func() []harness.Program
	// Write runs a program; nil means the program's own Write.
	Write func(ctx context.Context, p harness.Program, dir, request string) (string, error)
	// Wait is how long a program has to answer; zero means three minutes.
	Wait time.Duration

	chosen string // the pick, kept here too for a pane without a data folder
}

// Programs returns the installed programs, in the order they are offered.
func (s *Suggester) Programs() []harness.Program {
	if s.Find != nil {
		return s.Find()
	}
	return harness.Find()
}

// Chosen returns the program you picked, if you have and it is still
// installed.
func (s *Suggester) Chosen() (harness.Program, bool) {
	name := s.chosen
	if name == "" && s.DataRoot != "" {
		saved, err := os.ReadFile(filepath.Join(s.DataRoot, chosenFile))
		if err == nil {
			name = strings.TrimSpace(string(saved))
		}
	}
	if !slices.Contains(harness.Names(), name) {
		return harness.Program{}, false
	}
	for _, p := range s.Programs() {
		if p.Name == name {
			return p, true
		}
	}
	return harness.Program{}, false
}

// Choose makes name the program that writes commit messages, from now on.
func (s *Suggester) Choose(name string) error {
	if !slices.Contains(harness.Names(), name) {
		return fmt.Errorf("%q is not a program the plugin runs", name)
	}
	s.chosen = name
	if s.DataRoot == "" {
		return nil
	}
	if err := os.MkdirAll(s.DataRoot, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(s.DataRoot, chosenFile), []byte(name+"\n"), 0o600)
}

// Prepare reads what is staged and makes the request of it: the fixed
// instructions, then the staged diff. A diff over 100 KB is cut at a line
// break, after git's summary of every staged file, and the request says so.
func (s *Suggester) Prepare() (harness.Request, error) {
	ctx := context.Background() // each git command has its own time limit
	patch, err := s.Diff(ctx, false)
	if err != nil {
		return harness.Request{}, err
	}
	if len(bytes.TrimSpace(patch)) == 0 {
		return harness.Request{}, ErrNothingStaged
	}
	request := harness.Request{Lines: bytes.Count(patch, []byte("\n"))}
	body := string(patch)
	if len(patch) > maxRequestDiff {
		stat, err := s.Diff(ctx, true)
		if err != nil {
			return harness.Request{}, err
		}
		cut := patch[:maxRequestDiff]
		if end := bytes.LastIndexByte(cut, '\n'); end >= 0 {
			cut = cut[:end+1]
		}
		request.Cut = true
		body = "The staged diff is cut at 100 KB. Every staged file:\n" + string(stat) + "\nThe diff, up to the cut:\n" + string(cut)
	}
	request.Text = instructions + "\n\n" + body
	return request, nil
}

// Suggest has p write a message for request and returns it, tidied. p runs
// in an empty folder made for it under the data folder, removed afterwards,
// and is stopped when ctx is done or its time is up.
func (s *Suggester) Suggest(ctx context.Context, p harness.Program, request harness.Request) (string, error) {
	dir, err := s.workDir()
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	wait := s.Wait
	if wait == 0 {
		wait = suggestWait
	}
	write := s.Write
	if write == nil {
		write = func(ctx context.Context, p harness.Program, dir, request string) (string, error) {
			return p.Write(ctx, dir, request)
		}
	}
	limited, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	answer, err := write(limited, p, dir, request.Text)
	switch {
	case err != nil && ctx.Err() != nil:
		return "", ctx.Err()
	case errors.Is(err, context.DeadlineExceeded):
		return "", fmt.Errorf("%s gave no answer within %v", p.Name, wait)
	case err != nil:
		return "", err
	}
	message := tidy(answer)
	switch {
	case message == "":
		return "", fmt.Errorf("%w: %s's answer was empty", ErrNoSuggestion, p.Name)
	case strings.Count(message, "\n") >= maxSuggestedLines:
		return "", fmt.Errorf("%w: %s's answer is more than %d lines long", ErrNoSuggestion, p.Name, maxSuggestedLines)
	}
	return message, nil
}

// workDir makes the empty folder a program runs in.
func (s *Suggester) workDir() (string, error) {
	if s.DataRoot == "" {
		return os.MkdirTemp("", "review-me-message-")
	}
	base := filepath.Join(s.DataRoot, "run")
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", err
	}
	return os.MkdirTemp(base, "message-")
}

// tidy makes a program's answer a message: code fences around it are
// dropped, with the indentation its lines share and the blank lines around
// it, and each line is cleaned as everything on screen is.
func tidy(answer string) string {
	lines := strings.Split(strings.ReplaceAll(answer, "\r\n", "\n"), "\n")
	fence := func(line string) bool { return strings.HasPrefix(strings.TrimSpace(line), "```") }
	blank := func(line string) bool { return strings.TrimSpace(line) == "" }
	trim := func() {
		for len(lines) > 0 && blank(lines[0]) {
			lines = lines[1:]
		}
		for len(lines) > 0 && blank(lines[len(lines)-1]) {
			lines = lines[:len(lines)-1]
		}
	}
	trim()
	if len(lines) > 0 && fence(lines[0]) {
		lines = lines[1:]
	}
	if len(lines) > 0 && fence(lines[len(lines)-1]) {
		lines = lines[:len(lines)-1]
	}
	trim()
	indent := -1
	for _, line := range lines {
		if blank(line) {
			continue
		}
		if n := len(line) - len(strings.TrimLeft(line, " ")); indent < 0 || n < indent {
			indent = n
		}
	}
	out := make([]string, len(lines))
	for i, line := range lines {
		if blank(line) {
			continue
		}
		out[i] = tty.Clean(strings.TrimRight(line[max(indent, 0):], " \t"))
	}
	return strings.Join(out, "\n")
}
