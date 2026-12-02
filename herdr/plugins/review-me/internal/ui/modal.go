package ui

import (
	"fmt"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Questions, and the output of a commit that was refused, open as a framed
// box in the middle of the screen, over the list and the diff.

// notice is a box of text that any key closes. The key that closes it is not
// acted on, as with help, unless the box offers it as its action.
type notice struct {
	title string
	lines []string // shown line by line
	note  string   // after the lines
	// action, when set, is the one key the box offers besides closing it.
	action *noticeAction
	// endFirst keeps the end of lines that do not fit, rather than the
	// start: what a refusing hook said last is what explains it.
	endFirst bool
}

// noticeAction is a key a notice offers: it closes the box, then runs.
type noticeAction struct {
	key   string // as tty.Key.String names it
	label string // for the line of keys: "s sends this to the agent"
	more  string // for the line saying lines were cut: "s sends all of them"
	run   func()
}

const (
	// maxModalWidth is the widest a box is drawn, frame included.
	maxModalWidth = 76
	// minModalInner is the narrowest the text inside a box is laid out,
	// unless the pane itself is narrower.
	minModalInner = 34
)

var (
	modalBorder = tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7)}
	modalTitle  = tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7), Bold: true}
	modalKeys   = tty.Style{Faint: true}
)

// modalLine is one line of a box's text.
type modalLine struct {
	text  string
	style tty.Style
}

// modalWrap lays text out in rows of a box's width, each paragraph after the
// indent.
func modalWrap(text string, width int, style tty.Style, indent string) []modalLine {
	var out []modalLine
	for _, paragraph := range strings.Split(text, "\n") {
		for _, row := range tty.Wrap(paragraph, width-len(indent)) {
			out = append(out, modalLine{indent + row, style})
		}
	}
	return out
}

// modalContent is what the open question or notice shows: the title, the
// body, and the lines at the end that must never be cut (what each key does).
func (m *Model) modalContent(inner int) (title string, body, tail []modalLine, ok bool) {
	wrap := modalWrap
	blank := modalLine{}
	switch {
	case m.Confirm != nil:
		q := m.Confirm
		for _, text := range q.warnings {
			warning := wrap(text, inner-2, WarnStyle, "")
			for i := range warning {
				prefix := "  "
				if i == 0 {
					prefix = "⚠ "
				}
				warning[i].text = prefix + warning[i].text
			}
			body = append(append(body, warning...), blank)
		}
		body = append(body, wrap(q.Question, inner, tty.Style{}, "")...)
		if len(q.lines) > 0 {
			body = append(body, blank)
			for _, line := range q.lines {
				if strings.TrimSpace(line) == "" {
					body = append(body, blank)
					continue
				}
				body = append(body, wrap(line, inner, tty.Style{}, "  ")...)
			}
		}
		if q.itemsHead != "" {
			body = append(body, blank, modalLine{q.itemsHead, titleStyle})
			for _, item := range q.items {
				body = append(body, modalLine{"  " + tty.Truncate(item, inner-2), tty.Style{}})
			}
		}
		keys := q.keys
		if keys == "" {
			keys = "y yes · any other key cancels"
		}
		return q.title, body, append([]modalLine{blank}, wrap(keys, inner, modalKeys, "")...), true
	case m.popup != nil:
		for _, line := range m.popup.lines {
			body = append(body, wrap(line, inner, tty.Style{}, "")...)
		}
		if m.popup.note != "" {
			tail = append(tail, blank)
			tail = append(tail, wrap(m.popup.note, inner, titleStyle, "")...)
		}
		keys := "any key closes this"
		if a := m.popup.action; a != nil {
			keys = a.label + " · any other key closes this"
		}
		tail = append(tail, blank)
		tail = append(tail, wrap(keys, inner, modalKeys, "")...)
		return m.popup.title, body, tail, true
	case m.watch != nil: // a commit is running
		title, body, tail = m.watch.content(inner)
		return title, body, tail, true
	}
	return "", nil, nil, false
}

// modalBox draws the open question or notice as a framed box that fits in
// width columns and height rows, or returns nil when neither is open. When
// the text is taller than the space, the body is cut, never the end.
func (m *Model) modalBox(width, height int) []tty.Line {
	outer := min(maxModalWidth, width-4)
	if outer < minModalInner+4 {
		outer = width // a narrow pane: the box takes all of it
	}
	inner := outer - 4
	if inner < 4 || height < 4 {
		return nil
	}
	title, body, tail, ok := m.modalContent(inner)
	if !ok {
		return nil
	}
	// Narrow the box to its text, so that a short question is a small box.
	widest := tty.Width(title) + 4
	for _, line := range append(append([]modalLine{}, body...), tail...) {
		widest = max(widest, tty.Width(line.text))
	}
	if inner > max(widest, minModalInner) {
		inner = max(widest, minModalInner)
		title, body, tail, _ = m.modalContent(inner)
		outer = inner + 4
	}

	room := height - 2 // the top and bottom borders
	if len(body)+len(tail) > room {
		keep := max(0, room-len(tail)-1)
		if p := m.popup; p != nil && p.endFirst && m.Confirm == nil && keep < len(body) {
			// The box keeps whole lines from the end, and counts the ones
			// above as they were printed, not as rows: a line wider than the
			// box takes several.
			shown, rows := 0, 0
			for i := len(p.lines) - 1; i >= 0; i-- {
				n := len(modalWrap(p.lines[i], inner, tty.Style{}, ""))
				if rows+n > keep {
					break
				}
				shown, rows = shown+1, rows+n
			}
			if shown == 0 { // the last line alone is taller than the box: its end shows
				shown, rows = 1, keep
			}
			hidden := len(p.lines) - shown
			cut := fmt.Sprintf("… %d earlier lines", hidden)
			if hidden == 1 {
				cut = "… 1 earlier line"
			}
			if p.action != nil && p.action.more != "" {
				cut += " · " + p.action.more
			}
			body = append([]modalLine{{tty.Truncate(cut, inner), modalKeys}}, body[len(body)-rows:]...)
		} else {
			body = append(body[:min(keep, len(body))], modalLine{"…", modalKeys})
		}
		if len(body)+len(tail) > room { // not even that fits: the end wins
			body = nil
			tail = tail[max(0, len(tail)-room):]
		}
	}

	top := "┌─ " + tty.Truncate(title, outer-6) + " "
	box := []tty.Line{{Spans: []tty.Span{
		{Text: "┌─ ", Style: modalBorder},
		{Text: tty.Truncate(title, outer-6), Style: modalTitle},
		{Text: " " + strings.Repeat("─", max(0, outer-1-tty.Width(top))) + "┐", Style: modalBorder},
	}}}
	for _, line := range append(body, tail...) {
		row := []tty.Span{{Text: "│ ", Style: modalBorder}}
		row = append(row, tty.Line{Spans: []tty.Span{{Text: line.text, Style: line.style}}}.Fit(inner)...)
		row = append(row, tty.Span{Text: " │", Style: modalBorder})
		box = append(box, tty.Line{Spans: row})
	}
	box = append(box, tty.Line{Spans: []tty.Span{{Text: "└" + strings.Repeat("─", outer-2) + "┘", Style: modalBorder}}})
	return box
}

// overlay puts a box in the middle of rows [from, to) of the screen. The rows
// it covers show the box and nothing else.
func overlay(lines, box []tty.Line, from, to, width int) []tty.Line {
	if len(box) == 0 || to-from < len(box) {
		return lines
	}
	boxWidth := 0
	for _, span := range box[0].Spans {
		boxWidth += tty.Width(span.Text)
	}
	left := max(0, (width-boxWidth)/2)
	start := from + (to-from-len(box))/2
	for i, row := range box {
		spans := append([]tty.Span{{Text: strings.Repeat(" ", left)}}, row.Spans...)
		lines[start+i] = tty.Line{Spans: spans}
	}
	return lines
}
