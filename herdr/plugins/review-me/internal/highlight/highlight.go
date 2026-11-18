// Package highlight colours source code for the diff view, using Chroma's
// lexers and one small built-in colour set.
//
// The code being coloured was written by an agent, and pattern-based lexers
// can be made to run for a very long time by unusual input. So highlighting
// is always optional: past a size cap or a time budget, the lines are simply
// shown plain.
package highlight

import (
	"path/filepath"
	"strings"
	"time"

	"github.com/alecthomas/chroma/v2"
	"github.com/alecthomas/chroma/v2/lexers"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

const (
	// MaxBytes is the most text highlighted in one go.
	MaxBytes = 256 << 10
	// MaxLineBytes rules out minified files, which are slow and pointless to colour.
	MaxLineBytes = 2000
)

// TimeBudget is how long highlighting one file may take in total. Chroma also
// limits each single pattern match to 250 ms; this bounds the whole.
var TimeBudget = 400 * time.Millisecond

// Tokenise runs a lexer. It is a variable so tests can stand in a slow one.
var Tokenise = func(lexer chroma.Lexer, text string) ([]chroma.Token, error) {
	iterator, err := lexer.Tokenise(nil, text)
	if err != nil {
		return nil, err
	}
	return iterator.Tokens(), nil
}

// Budget is the time one file may spend on highlighting, however many pieces
// it is coloured in. A diff is coloured hunk by hunk; without a shared limit
// a file of many slow hunks would hold the pane up for the sum of them.
type Budget struct{ left time.Duration }

// NewBudget returns the budget for one file.
func NewBudget() *Budget { return &Budget{left: TimeBudget} }

// Lines colours lines as the package-level Lines does, within what is left of
// the budget. Once the budget is spent it returns at once, uncoloured.
func (b *Budget) Lines(filename string, lines []string) (styled [][]tty.Span, ok bool) {
	if b.left <= 0 {
		return nil, false
	}
	start := time.Now()
	styled, ok = colour(filename, lines, b.left)
	b.left -= time.Since(start)
	return styled, ok
}

// Lines colours consecutive lines of the file called filename. It returns the
// spans of each line, whose text is exactly that line. ok is false when the
// lines were not highlighted: unknown file type, too large, or too slow.
func Lines(filename string, lines []string) (styled [][]tty.Span, ok bool) {
	return NewBudget().Lines(filename, lines)
}

func colour(filename string, lines []string, limit time.Duration) (styled [][]tty.Span, ok bool) {
	if len(lines) == 0 || filename == "" {
		return nil, false
	}
	total := 0
	for _, line := range lines {
		if len(line) > MaxLineBytes {
			return nil, false
		}
		if total += len(line) + 1; total > MaxBytes {
			return nil, false
		}
	}
	lexer := lexers.Match(filepath.Base(filename))
	if lexer == nil {
		return nil, false
	}
	lexer = chroma.Coalesce(lexer)

	// Lexers rewrite Windows line endings. The carriage return is therefore
	// kept away from the lexer and put back, uncoloured, afterwards.
	source := make([]string, len(lines))
	for i, line := range lines {
		source[i] = strings.TrimSuffix(line, "\r")
	}

	// The lexer runs on its own goroutine so that it can be abandoned. An
	// abandoned run finishes on its own, bounded by the size cap above.
	done := make(chan []chroma.Token, 1)
	run := Tokenise
	go func() {
		defer func() {
			if recover() != nil {
				done <- nil
			}
		}()
		tokens, err := run(lexer, strings.Join(source, "\n")+"\n")
		if err != nil {
			tokens = nil
		}
		done <- tokens
	}()
	var tokens []chroma.Token
	select {
	case tokens = <-done:
	case <-time.After(limit):
		return nil, false
	}
	if tokens == nil {
		return nil, false
	}

	styled = make([][]tty.Span, len(lines))
	line := 0
	for _, token := range tokens {
		style := styleOf(token.Type)
		for i, part := range strings.Split(token.Value, "\n") {
			if i > 0 {
				line++
			}
			if line >= len(lines) {
				break
			}
			if part != "" {
				styled[line] = append(styled[line], tty.Span{Text: part, Style: style})
			}
		}
	}
	for i, line := range lines {
		if strings.HasSuffix(line, "\r") {
			styled[i] = append(styled[i], tty.Span{Text: "\r"})
		}
	}
	// A lexer may still normalise what it reads. The reviewer must see the
	// file as it is, so any difference at all means no colour.
	for i, spans := range styled {
		var joined strings.Builder
		for _, span := range spans {
			joined.WriteString(span.Text)
		}
		if joined.String() != lines[i] {
			return nil, false
		}
	}
	return styled, true
}

var (
	colourComment  = tty.Style{FG: tty.RGB(0x73, 0x7a, 0xa2), Italic: true}
	colourString   = tty.Style{FG: tty.RGB(0x9e, 0xce, 0x6a)}
	colourNumber   = tty.Style{FG: tty.RGB(0xff, 0x9e, 0x64)}
	colourKeyword  = tty.Style{FG: tty.RGB(0xbb, 0x9a, 0xf7)}
	colourType     = tty.Style{FG: tty.RGB(0x2a, 0xc3, 0xde)}
	colourFunction = tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7)}
	colourName     = tty.Style{FG: tty.RGB(0xe0, 0xaf, 0x68)}
	colourTag      = tty.Style{FG: tty.RGB(0xf7, 0x76, 0x8e)}
	colourOperator = tty.Style{FG: tty.RGB(0x89, 0xdd, 0xff)}
)

// styleOf maps a kind of token to a colour. Anything not listed keeps the
// terminal's own text colour.
func styleOf(kind chroma.TokenType) tty.Style {
	switch {
	case kind.InCategory(chroma.Comment):
		return colourComment
	case kind.InSubCategory(chroma.LiteralString):
		return colourString
	case kind.InSubCategory(chroma.LiteralNumber):
		return colourNumber
	case kind == chroma.KeywordType:
		return colourType
	case kind.InCategory(chroma.Keyword):
		return colourKeyword
	case kind == chroma.NameFunction, kind == chroma.NameFunctionMagic:
		return colourFunction
	case kind == chroma.NameClass, kind == chroma.NameBuiltin, kind == chroma.NameBuiltinPseudo, kind == chroma.NameException:
		return colourType
	case kind == chroma.NameTag:
		return colourTag
	case kind == chroma.NameAttribute, kind == chroma.NameDecorator, kind == chroma.NameConstant:
		return colourName
	case kind.InCategory(chroma.Operator):
		return colourOperator
	}
	return tty.Style{}
}
