package highlight_test

import (
	"strings"
	"testing"
	"time"

	"github.com/alecthomas/chroma/v2"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/highlight"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func text(spans []tty.Span) string {
	var b strings.Builder
	for _, span := range spans {
		b.WriteString(span.Text)
	}
	return b.String()
}

// styleOfWord returns the style given to the span that is exactly word.
func styleOfWord(t *testing.T, spans []tty.Span, word string) tty.Style {
	t.Helper()
	for _, span := range spans {
		if span.Text == word {
			return span.Style
		}
	}
	t.Fatalf("no span is exactly %q in %q", word, text(spans))
	return tty.Style{}
}

func TestLines_GoSourceIsColouredByKind(t *testing.T) {
	lines := []string{
		"package main",
		"",
		`func greet() string { return "hi" + name(42) } // trailing note`,
	}

	styled, ok := highlight.Lines("cmd/app/main.go", lines)
	if !ok {
		t.Fatal("Go source was not highlighted")
	}
	if len(styled) != len(lines) {
		t.Fatalf("got %d lines, want %d", len(styled), len(lines))
	}
	plain := tty.Style{}
	keyword := styleOfWord(t, styled[2], "func")
	str := styleOfWord(t, styled[2], `"hi"`)
	number := styleOfWord(t, styled[2], "42")
	comment := styleOfWord(t, styled[2], "// trailing note")
	for name, style := range map[string]tty.Style{"keyword": keyword, "string": str, "number": number, "comment": comment} {
		if style == plain {
			t.Errorf("%s has no colour", name)
		}
	}
	if keyword == str || str == number || keyword == comment {
		t.Errorf("kinds share a style: keyword %+v, string %+v, number %+v, comment %+v", keyword, str, number, comment)
	}
}

// Whatever the colouring does, the text itself must come back unchanged, line
// for line: these spans are what the reviewer reads and comments on.
func TestLines_TextIsPreservedExactly(t *testing.T) {
	samples := map[string][]string{
		"a.go":       {"package a", "\tx := `raw", "still raw`", "", "/* block", "   comment */ y()"},
		"b.py":       {"def f(x):", "    '''doc", "    string'''", "    return x  # note", ""},
		"c.ts":       {"const a: number = 1;", "export function f<T>(x: T): T { return x }"},
		"d.json":     {`{"key": [1, 2.5, true, null], "s": "v"}`},
		"e.md":       {"# Title", "", "Some *text* with `code`.", "```go", "x := 1", "```"},
		"f.sh":       {"#!/bin/sh", `echo "$HOME" | sed 's/a/b/'`, "if [ -f x ]; then exit 1; fi"},
		"g.toml":     {"[section]", `key = "value"`, "n = 3"},
		"h.yaml":     {"a:", "  - b: 1", "  - c: 'two'"},
		"Makefile":   {"build:", "\tgo build ./...", ".PHONY: build"},
		"Dockerfile": {"FROM scratch", "COPY a /a", `CMD ["/a"]`},
		"odd.go":     {"x := 1\r", "tab\there", "unicode 日本語 ok", "trailing spaces   "},
	}
	for name, lines := range samples {
		styled, ok := highlight.Lines(name, lines)
		if !ok {
			t.Errorf("%s: not highlighted", name)
			continue
		}
		if len(styled) != len(lines) {
			t.Errorf("%s: got %d lines, want %d", name, len(styled), len(lines))
			continue
		}
		for i, line := range lines {
			if got := text(styled[i]); got != line {
				t.Errorf("%s line %d: text changed from %q to %q", name, i+1, line, got)
			}
		}
	}
}

func TestLines_ATokenSpanningLinesColoursEachLine(t *testing.T) {
	styled, ok := highlight.Lines("x.go", []string{"/* first", "second", "third */", "code()"})
	if !ok {
		t.Fatal("not highlighted")
	}
	comment := styled[0][0].Style
	if comment == (tty.Style{}) {
		t.Fatal("the comment has no colour")
	}
	for i := 0; i < 3; i++ {
		for _, span := range styled[i] {
			if span.Style != comment {
				t.Errorf("line %d: %q is not in the comment style", i+1, span.Text)
			}
		}
	}
}

func TestLines_UnknownFileTypesAreLeftPlain(t *testing.T) {
	for _, name := range []string{"notes.zzunknown", "LICENSE-odd-name", ""} {
		if _, ok := highlight.Lines(name, []string{"some text"}); ok {
			t.Errorf("%q was highlighted although its type is unknown", name)
		}
	}
	if _, ok := highlight.Lines("a.go", nil); ok {
		t.Error("no lines were reported as highlighted")
	}
}

func TestLines_OversizedInputIsLeftPlain(t *testing.T) {
	long := strings.Repeat("x", highlight.MaxLineBytes+1)
	if _, ok := highlight.Lines("a.go", []string{"package a", long}); ok {
		t.Error("a very long line was highlighted; minified files must be left plain")
	}
	many := make([]string, highlight.MaxBytes/10+10)
	for i := range many {
		many[i] = "x := 12345"
	}
	if _, ok := highlight.Lines("a.go", many); ok {
		t.Error("input over the size cap was highlighted")
	}
}

// A file can be written to make a pattern-based lexer run for a very long
// time. Highlighting then gives up and the file is shown plain.
func TestLines_ALexerThatRunsLongIsAbandoned(t *testing.T) {
	oldTokenise, oldBudget := highlight.Tokenise, highlight.TimeBudget
	defer func() { highlight.Tokenise, highlight.TimeBudget = oldTokenise, oldBudget }()
	highlight.TimeBudget = 30 * time.Millisecond
	release := make(chan struct{})
	defer close(release)
	highlight.Tokenise = func(chroma.Lexer, string) ([]chroma.Token, error) {
		<-release // never finishes on its own
		return nil, nil
	}

	start := time.Now()
	if _, ok := highlight.Lines("a.go", []string{"package a"}); ok {
		t.Error("a lexer that never finished still produced highlighting")
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Errorf("gave up after %v, want about %v", elapsed, highlight.TimeBudget)
	}
}

func TestLines_ALexerThatPanicsIsSurvived(t *testing.T) {
	oldTokenise := highlight.Tokenise
	defer func() { highlight.Tokenise = oldTokenise }()
	highlight.Tokenise = func(chroma.Lexer, string) ([]chroma.Token, error) { panic("lexer bug") }

	if _, ok := highlight.Lines("a.go", []string{"package a"}); ok {
		t.Error("a panicking lexer produced highlighting")
	}
}

// Found by an independent review: the time limit applied to every hunk side
// separately, so a file of many slow hunks froze the pane for seconds.
func TestBudget_Lines_OneBudgetCoversAWholeFile(t *testing.T) {
	oldTokenise, oldBudget := highlight.Tokenise, highlight.TimeBudget
	defer func() { highlight.Tokenise, highlight.TimeBudget = oldTokenise, oldBudget }()
	highlight.TimeBudget = 40 * time.Millisecond
	release := make(chan struct{})
	defer close(release)
	highlight.Tokenise = func(chroma.Lexer, string) ([]chroma.Token, error) {
		<-release
		return nil, nil
	}

	file := highlight.NewBudget()
	start := time.Now()
	for hunk := 0; hunk < 20; hunk++ {
		if _, ok := file.Lines("a.go", []string{"package a"}); ok {
			t.Fatal("a lexer that never finishes produced highlighting")
		}
	}
	if elapsed := time.Since(start); elapsed > 4*highlight.TimeBudget {
		t.Errorf("20 slow hunks took %v; one budget of %v should bound them all", elapsed, highlight.TimeBudget)
	}
}
