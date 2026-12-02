package ui

import (
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// pickItem is one choice: what is shown, and what choosing it yields.
type pickItem struct {
	label string
	value string
}

// picker is a list the user narrows by typing. Letters are always filter
// text here, never commands.
type picker struct {
	title    string
	hint     string
	items    []pickItem
	filter   string
	cursor   int // index into visible()
	top      int
	ranged   bool   // Tab marks one end of a range
	anchor   string // value of the marked item
	freeText bool   // Enter with no match chooses the typed text itself
	choose   func(values []string)
	// cancel, when set, runs after Esc closes the picker without a choice.
	cancel    func()
	cancelled bool
}

// visible returns the items the filter leaves, in their original order.
func (p *picker) visible() []pickItem {
	if p.filter == "" {
		return p.items
	}
	needle := strings.ToLower(p.filter)
	var out []pickItem
	for _, item := range p.items {
		if strings.Contains(strings.ToLower(item.label), needle) {
			out = append(out, item)
		}
	}
	return out
}

func (p *picker) setFilter(filter string) {
	p.filter = filter
	p.cursor, p.top = 0, 0
}

// paste adds pasted text to the filter. Line breaks are dropped: a filter is one line.
func (p *picker) paste(text string) {
	p.setFilter(p.filter + strings.NewReplacer("\r", "", "\n", "").Replace(text))
}

// key handles one key and reports whether the picker is finished.
func (p *picker) key(key tty.Key, pageSize int) (done bool) {
	visible := p.visible()
	move := func(delta int) {
		p.cursor = max(0, min(len(visible)-1, p.cursor+delta))
	}
	switch name := key.String(); name {
	case "esc":
		p.cancelled = true
		return true
	case "enter":
		return p.accept(visible)
	case "up", "ctrl+p":
		move(-1)
	case "down", "ctrl+n":
		move(1)
	case "pgup":
		move(-pageSize)
	case "pgdn":
		move(pageSize)
	case "tab":
		if p.ranged && len(visible) > 0 {
			if current := visible[p.cursor].value; p.anchor == current {
				p.anchor = ""
			} else {
				p.anchor = current
			}
		}
	case "backspace":
		if runes := []rune(p.filter); len(runes) > 0 {
			p.setFilter(string(runes[:len(runes)-1]))
		}
	case "ctrl+u":
		p.setFilter("")
	default:
		if key.Name == "" && !key.Ctrl && !key.Alt {
			p.setFilter(p.filter + string(key.Rune))
		}
	}
	return false
}

func (p *picker) accept(visible []pickItem) (done bool) {
	if len(visible) == 0 {
		if p.freeText && p.filter != "" {
			p.choose([]string{p.filter})
			return true
		}
		return false
	}
	current := visible[p.cursor].value
	if !p.ranged || p.anchor == "" || p.anchor == current {
		p.choose([]string{current})
		return true
	}
	// A range runs between the marked item and the current one, in list order.
	first, last := -1, -1
	for i, item := range p.items {
		if item.value == p.anchor || item.value == current {
			if first < 0 {
				first = i
			}
			last = i
		}
	}
	p.choose([]string{p.items[first].value, p.items[last].value})
	return true
}

// view renders the picker into height rows of a pane width columns wide.
func (p *picker) view(height, width int) []tty.Line {
	lines := []tty.Line{
		{Spans: []tty.Span{{Text: " " + p.title, Style: titleStyle}}},
		{Spans: []tty.Span{{Text: " / ", Style: noticeStyle}, {Text: p.filter}, {Text: "█", Style: noticeStyle}}},
		{},
	}
	visible := p.visible()
	rows := height - len(lines)
	if rows < 1 {
		return clip(lines, height)
	}
	if len(visible) == 0 {
		message := "No matches."
		if p.freeText && p.filter != "" {
			message = "No branch matches. Enter uses \"" + p.filter + "\" as typed."
		}
		return clip(append(lines, noticeLines(message, noticeStyle, width)...), height)
	}
	p.top = scrollTo(p.top, p.cursor, rows)
	for i := p.top; i < len(visible) && i < p.top+rows; i++ {
		mark := "   "
		if p.ranged && visible[i].value == p.anchor {
			mark = " * "
		}
		line := tty.Line{Spans: []tty.Span{{Text: mark + visible[i].label}}}
		if i == p.cursor {
			line.Spans[0].Style = cursorStyle
			line.Fill = cursorStyle
		}
		lines = append(lines, line)
	}
	return clip(lines, height)
}

// scrollTo returns the first visible row such that cursor is on screen.
func scrollTo(top, cursor, rows int) int {
	if cursor < top {
		return cursor
	}
	if cursor >= top+rows {
		return cursor - rows + 1
	}
	return top
}

// clip pads or cuts lines to exactly height rows.
func clip(lines []tty.Line, height int) []tty.Line {
	if height <= 0 {
		return nil
	}
	for len(lines) < height {
		lines = append(lines, tty.Line{})
	}
	return lines[:height]
}
