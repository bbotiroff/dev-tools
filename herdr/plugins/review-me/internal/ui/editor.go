package ui

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Editor is the box a comment is written in. Every printable key is text
// here; none of them is a command.
type Editor struct {
	title string
	lines [][]rune
	row   int
	col   int // in runes
	top   int // first line shown
	save  func(text string)
}

// NewEditor opens an editor on text, with the cursor at its end. save is
// called with the final text if the user keeps a non-empty comment.
func NewEditor(title, text string, save func(string)) *Editor {
	e := &Editor{title: title, save: save}
	for _, line := range strings.Split(text, "\n") {
		e.lines = append(e.lines, []rune(line))
	}
	e.row = len(e.lines) - 1
	e.col = len(e.lines[e.row])
	return e
}

// setText replaces what is in the box, with the cursor at its end.
func (e *Editor) setText(text string) {
	e.lines = nil
	for _, line := range strings.Split(text, "\n") {
		e.lines = append(e.lines, []rune(line))
	}
	e.row, e.col, e.top = 0, 0, 0 // read from the first line
}

func (e *Editor) Text() string {
	parts := make([]string, len(e.lines))
	for i, line := range e.lines {
		parts[i] = string(line)
	}
	return strings.Join(parts, "\n")
}

// commit keeps what has been typed, unless it is blank.
func (e *Editor) commit() {
	if text := strings.TrimSpace(e.Text()); text != "" {
		e.save(text)
	}
}

// Key handles one key and reports whether the editor is finished.
func (e *Editor) Key(key tty.Key) (done bool) {
	line := e.lines[e.row]
	switch name := key.String(); name {
	case "esc":
		return true
	case "enter":
		e.commit()
		return true
	case "alt+enter", "ctrl+j":
		e.newline()
	case "backspace":
		switch {
		case e.col > 0:
			e.lines[e.row] = append(line[:e.col-1:e.col-1], line[e.col:]...)
			e.col--
		case e.row > 0:
			e.joinWithPrevious()
		}
	case "delete":
		switch {
		case e.col < len(line):
			e.lines[e.row] = append(line[:e.col:e.col], line[e.col+1:]...)
		case e.row < len(e.lines)-1:
			e.row, e.col = e.row+1, 0
			e.joinWithPrevious()
		}
	case "left":
		switch {
		case e.col > 0:
			e.col--
		case e.row > 0:
			e.row--
			e.col = len(e.lines[e.row])
		}
	case "right":
		switch {
		case e.col < len(line):
			e.col++
		case e.row < len(e.lines)-1:
			e.row, e.col = e.row+1, 0
		}
	case "up":
		if e.row > 0 {
			e.row--
			e.col = min(e.col, len(e.lines[e.row]))
		}
	case "down":
		if e.row < len(e.lines)-1 {
			e.row++
			e.col = min(e.col, len(e.lines[e.row]))
		}
	case "home", "ctrl+a":
		e.col = 0
	case "end", "ctrl+e":
		e.col = len(line)
	case "ctrl+u":
		e.lines[e.row] = append([]rune(nil), line[e.col:]...)
		e.col = 0
	case "ctrl+k":
		e.lines[e.row] = line[:e.col:e.col]
	case "ctrl+w":
		start := e.col
		for start > 0 && unicode.IsSpace(line[start-1]) {
			start--
		}
		for start > 0 && !unicode.IsSpace(line[start-1]) {
			start--
		}
		e.lines[e.row] = append(line[:start:start], line[e.col:]...)
		e.col = start
	default:
		if key.Name == "" && !key.Ctrl && !key.Alt {
			e.insert(key.Rune)
		}
	}
	return false
}

func (e *Editor) insert(r rune) {
	line := e.lines[e.row]
	updated := make([]rune, 0, len(line)+1)
	updated = append(append(append(updated, line[:e.col]...), r), line[e.col:]...)
	e.lines[e.row] = updated
	e.col++
}

func (e *Editor) newline() {
	line := e.lines[e.row]
	rest := append([]rune(nil), line[e.col:]...)
	e.lines[e.row] = line[:e.col:e.col]
	e.lines = append(e.lines[:e.row+1], append([][]rune{rest}, e.lines[e.row+1:]...)...)
	e.row, e.col = e.row+1, 0
}

// joinWithPrevious appends the current line to the one above it.
func (e *Editor) joinWithPrevious() {
	previous := e.lines[e.row-1]
	e.col = len(previous)
	e.lines[e.row-1] = append(previous[:len(previous):len(previous)], e.lines[e.row]...)
	e.lines = append(e.lines[:e.row], e.lines[e.row+1:]...)
	e.row--
}

// Paste inserts pasted text at the cursor, line breaks included.
func (e *Editor) Paste(text string) {
	text = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text)
	for _, r := range text {
		if r == '\n' {
			e.newline()
		} else {
			e.insert(r)
		}
	}
}

// height is how many rows the editor would like, within the rows available.
func (e *Editor) height(available int) int {
	return max(0, min(available, min(9, len(e.lines)+1)))
}

// View draws the title and as much of the text as fits in rows, keeping the
// cursor in sight both down and across.
func (e *Editor) View(rows, width int) []tty.Line {
	if rows <= 0 {
		return nil
	}
	lines := []tty.Line{{Spans: []tty.Span{{Text: " " + e.title, Style: editorTitle}}, Fill: editorTitle}}
	textRows := rows - 1
	if textRows > 0 {
		e.top = scrollTo(e.top, e.row, textRows)
	}
	// When there is more below than fits, the last row says so.
	more := 0
	if textRows > 1 && len(e.lines) > e.top+textRows {
		textRows--
		e.top = scrollTo(e.top, e.row, textRows)
		more = len(e.lines) - (e.top + textRows)
	}

	for i := e.top; i < len(e.lines) && i < e.top+textRows; i++ {
		text := tty.Line{Spans: []tty.Span{{Text: string(e.lines[i]), Style: editorText}}, Fill: editorText}
		offset := 0
		if i == e.row {
			line := e.lines[i]
			under := " " // at the end of the line the cursor sits on a blank
			after := ""
			if e.col < len(line) {
				under, after = string(line[e.col]), string(line[e.col+1:])
			}
			text.Spans = []tty.Span{
				{Text: string(line[:e.col]), Style: editorText},
				{Text: under, Style: editorCursor},
				{Text: after, Style: editorText},
			}
			// Scroll sideways just far enough to keep the cursor on screen.
			offset = max(0, tty.Width(string(line[:e.col]))+tty.Width(under)-(width-2))
		}
		row := tty.Line{Spans: []tty.Span{{Text: " ", Style: editorText}}, Fill: editorText}
		row.Spans = append(row.Spans, text.Window(offset).Spans...)
		lines = append(lines, row)
	}
	if more > 0 {
		lines = append(lines, tty.Line{Spans: []tty.Span{{Text: fmt.Sprintf("  ↓ %d more lines; ↓ to read them", more), Style: editorTitle}}, Fill: editorText})
	}
	for len(lines) < rows {
		lines = append(lines, tty.Line{Fill: editorText})
	}
	return lines[:rows]
}
