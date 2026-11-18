// Package tty is the plugin's terminal layer: raw-mode input decoding, styled
// line rendering and a screen that repaints only what changed. It is written
// here, on golang.org/x/term alone, so that no TUI framework (and none of the
// packages such frameworks link) is part of the plugin.
package tty

import (
	"sort"
	"strconv"
	"strings"
	"unicode"
)

const (
	tabSpaces = "    "
	ellipsis  = "…"
)

// Clean returns text that is safe to write to a terminal. Text shown by the
// plugin comes from files an agent wrote, so it must never be able to move the
// cursor, change colours or end a paste. Control characters become visible
// placeholders (ESC is shown as ␛), tabs become spaces, and invisible format
// characters such as right-to-left overrides become U+FFFD.
func Clean(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s { // invalid UTF-8 bytes arrive here as U+FFFD
		switch {
		case r == '\t':
			b.WriteString(tabSpaces)
		case r < 0x20:
			b.WriteRune(0x2400 + r) // Unicode "control pictures": ␀ ␛ ␊ ...
		case r == 0x7f:
			b.WriteRune(0x2421) // ␡
		case r >= 0x80 && r < 0xa0, Invisible(r): // C1 controls, and characters that draw nothing
			b.WriteRune(unicode.ReplacementChar)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Invisible reports whether a character draws nothing at all, so that text
// containing it looks exactly like text without it: zero-width and
// directional format characters, line and paragraph separators, variation
// selectors, and the fillers and joiners Unicode calls "default ignorable".
// Clean shows each of them as U+FFFD.
//
// Accents and vowel signs that attach to the letter before them are not in
// this set: they change what is drawn, and are part of ordinary text.
func Invisible(r rune) bool {
	return unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp,
		unicode.Variation_Selector, unicode.Other_Default_Ignorable_Code_Point)
}

// Width is the number of terminal columns s occupies once cleaned.
func Width(s string) int {
	width := 0
	for _, r := range Clean(s) {
		width += runeWidth(r)
	}
	return width
}

// Truncate shortens text to at most width columns, ending in an ellipsis when
// something was cut. The result is cleaned.
func Truncate(s string, width int) string {
	clean := Clean(s)
	if width <= 0 {
		return ""
	}
	total := 0
	for _, r := range clean {
		total += runeWidth(r)
	}
	if total <= width {
		return clean
	}
	var b strings.Builder
	col := 0
	for _, r := range clean {
		w := runeWidth(r)
		if col+w > width-1 { // one column is the ellipsis
			break
		}
		b.WriteRune(r)
		col += w
	}
	return b.String() + ellipsis
}

// Wrap breaks text into lines of at most width columns, at spaces. A word too
// long for a line is split. The result is cleaned and never empty.
func Wrap(s string, width int) []string {
	width = max(1, width)
	var lines []string
	line, col := "", 0
	for _, word := range strings.Fields(Clean(s)) {
		w := Width(word)
		if col > 0 && col+1+w <= width {
			line += " " + word
			col += 1 + w
			continue
		}
		if col > 0 {
			lines = append(lines, line)
		}
		for w > width {
			head, tail := splitAtWidth(word, width)
			lines = append(lines, head)
			word, w = tail, Width(tail)
		}
		line, col = word, w
	}
	if col > 0 || len(lines) == 0 {
		lines = append(lines, line)
	}
	return lines
}

// splitAtWidth cuts a word after as many characters as fit in width columns,
// and always after at least one, so that wrapping makes progress.
func splitAtWidth(word string, width int) (head, tail string) {
	col := 0
	for i, r := range word {
		w := runeWidth(r)
		if i > 0 && col+w > width {
			return word[:i], word[i:]
		}
		col += w
	}
	return word, ""
}

// TruncateLeft shortens text to at most width columns by dropping its
// beginning, so that the end stays visible: a long path keeps its file name.
// The result is cleaned.
func TruncateLeft(s string, width int) string {
	clean := Clean(s)
	if width <= 0 {
		return ""
	}
	runes := []rune(clean)
	total := 0
	for _, r := range runes {
		total += runeWidth(r)
	}
	if total <= width {
		return clean
	}
	kept, start := 0, len(runes)
	for start > 0 {
		w := runeWidth(runes[start-1])
		if kept+w > width-1 { // one column is the ellipsis
			break
		}
		kept += w
		start--
	}
	return ellipsis + string(runes[start:])
}

// wide lists, in order, the ranges terminals draw two columns wide: East
// Asian wide and fullwidth characters, and the emoji that are drawn as emoji
// by default. A symbol that is only an emoji when a variation selector
// follows it, such as U+2665, is one column.
var wide = [][2]rune{
	{0x1100, 0x115F}, {0x231A, 0x231B}, {0x23E9, 0x23EC}, {0x23F0, 0x23F0}, {0x23F3, 0x23F3},
	{0x25FD, 0x25FE}, {0x2614, 0x2615}, {0x2648, 0x2653}, {0x267F, 0x267F}, {0x2693, 0x2693},
	{0x26A1, 0x26A1}, {0x26AA, 0x26AB}, {0x26BD, 0x26BE}, {0x26C4, 0x26C5}, {0x26CE, 0x26CE},
	{0x26D4, 0x26D4}, {0x26EA, 0x26EA}, {0x26F2, 0x26F3}, {0x26F5, 0x26F5}, {0x26FA, 0x26FA},
	{0x26FD, 0x26FD}, {0x2705, 0x2705}, {0x270A, 0x270B}, {0x2728, 0x2728}, {0x274C, 0x274C},
	{0x274E, 0x274E}, {0x2753, 0x2755}, {0x2757, 0x2757}, {0x2795, 0x2797}, {0x27B0, 0x27B0},
	{0x27BF, 0x27BF}, {0x2B1B, 0x2B1C}, {0x2B50, 0x2B50}, {0x2B55, 0x2B55},
	{0x2E80, 0x303E}, {0x3041, 0x33FF}, {0x3400, 0x4DBF}, {0x4E00, 0x9FFF}, {0xA000, 0xA4CF},
	{0xAC00, 0xD7A3}, {0xF900, 0xFAFF}, {0xFE30, 0xFE4F}, {0xFF00, 0xFF60}, {0xFFE0, 0xFFE6},
	{0x1F004, 0x1F004}, {0x1F0CF, 0x1F0CF}, {0x1F18E, 0x1F18E}, {0x1F191, 0x1F19A},
	{0x1F1E6, 0x1F202}, {0x1F210, 0x1F23B}, {0x1F240, 0x1F248}, {0x1F250, 0x1F251},
	{0x1F260, 0x1F265}, {0x1F300, 0x1F320}, {0x1F32D, 0x1F335}, {0x1F337, 0x1F37C},
	{0x1F37E, 0x1F393}, {0x1F3A0, 0x1F3CA}, {0x1F3CF, 0x1F3D3}, {0x1F3E0, 0x1F3F0},
	{0x1F3F4, 0x1F3F4}, {0x1F3F8, 0x1F43E}, {0x1F440, 0x1F440}, {0x1F442, 0x1F4FC},
	{0x1F4FF, 0x1F53D}, {0x1F54B, 0x1F54E}, {0x1F550, 0x1F567}, {0x1F57A, 0x1F57A},
	{0x1F595, 0x1F596}, {0x1F5A4, 0x1F5A4}, {0x1F5FB, 0x1F64F}, {0x1F680, 0x1F6C5},
	{0x1F6CC, 0x1F6CC}, {0x1F6D0, 0x1F6D2}, {0x1F6D5, 0x1F6D7}, {0x1F6DC, 0x1F6DF},
	{0x1F6EB, 0x1F6EC}, {0x1F6F4, 0x1F6FC}, {0x1F7E0, 0x1F7EB}, {0x1F7F0, 0x1F7F0},
	{0x1F90C, 0x1F93A}, {0x1F93C, 0x1F945}, {0x1F947, 0x1F9FF}, {0x1FA70, 0x1FA7C},
	{0x1FA80, 0x1FA89}, {0x1FA8F, 0x1FAC6}, {0x1FACE, 0x1FADC}, {0x1FADF, 0x1FAE9},
	{0x1FAF0, 0x1FAF8}, {0x20000, 0x3FFFD},
}

// runeWidth is the column width of an already cleaned rune.
func runeWidth(r rune) int {
	if r < 0x300 {
		return 1
	}
	if unicode.In(r, unicode.Mn, unicode.Me) {
		return 0 // combining marks sit on the previous character
	}
	if r < wide[0][0] {
		return 1
	}
	// The first range that ends at or after r is the only one that can hold it.
	i := sort.Search(len(wide), func(i int) bool { return wide[i][1] >= r })
	if i < len(wide) && r >= wide[i][0] {
		return 2
	}
	return 1
}

// Color is a 24-bit colour; the zero value means the terminal's default.
type Color struct {
	R, G, B uint8
	Set     bool
}

// RGB returns a set colour.
func RGB(r, g, b uint8) Color { return Color{R: r, G: g, B: b, Set: true} }

// Style is how a run of text is drawn.
type Style struct {
	FG, BG                                  Color
	Bold, Faint, Italic, Underline, Reverse bool
}

// sgr is the escape sequence that switches the terminal to this style. It
// always starts from a reset, so styles never leak from one span to the next.
func (s Style) sgr() string {
	var b strings.Builder
	b.WriteString("\x1b[0")
	for _, attr := range []struct {
		on   bool
		code string
	}{{s.Bold, ";1"}, {s.Faint, ";2"}, {s.Italic, ";3"}, {s.Underline, ";4"}, {s.Reverse, ";7"}} {
		if attr.on {
			b.WriteString(attr.code)
		}
	}
	for _, colour := range []struct {
		c      Color
		prefix string
	}{{s.FG, ";38;2;"}, {s.BG, ";48;2;"}} {
		if colour.c.Set {
			b.WriteString(colour.prefix)
			b.WriteString(strconv.Itoa(int(colour.c.R)))
			b.WriteByte(';')
			b.WriteString(strconv.Itoa(int(colour.c.G)))
			b.WriteByte(';')
			b.WriteString(strconv.Itoa(int(colour.c.B)))
		}
	}
	b.WriteByte('m')
	return b.String()
}

// Span is a run of text in one style.
type Span struct {
	Text  string
	Style Style
}

// Line is one row of the screen.
type Line struct {
	Spans []Span
	Fill  Style // style of the padding after the last span
}

// Text returns an unstyled line.
func Text(s string) Line { return Line{Spans: []Span{{Text: s}}} }

// Fit returns the line as spans that are exactly width columns in total:
// cleaned, cut with an ellipsis if it is too long, padded in the Fill style
// if it is too short. Cells fitted separately can be joined into one row.
func (l Line) Fit(width int) []Span {
	if width <= 0 {
		return nil
	}
	texts := make([]string, len(l.Spans))
	total := 0
	for i, span := range l.Spans {
		texts[i] = Clean(span.Text)
		for _, r := range texts[i] {
			total += runeWidth(r)
		}
	}
	limit := width
	if total > width {
		limit = width - 1 // keep a column for the ellipsis
	}

	var out []Span
	col := 0
	cut := Style{}
	for i := 0; i < len(texts) && col <= limit; i++ {
		var kept strings.Builder
		full := true
		for _, r := range texts[i] {
			w := runeWidth(r)
			if col+w > limit {
				full = false
				break
			}
			kept.WriteRune(r)
			col += w
		}
		if kept.Len() > 0 {
			out = append(out, Span{Text: kept.String(), Style: l.Spans[i].Style})
		}
		if !full {
			cut = l.Spans[i].Style
			break
		}
	}
	if total > width {
		out = append(out, Span{Text: ellipsis, Style: cut})
		col++
	}
	if col < width {
		out = append(out, Span{Text: strings.Repeat(" ", width-col), Style: l.Fill})
	}
	return out
}

// Window returns the line scrolled sideways: its first offset columns are
// dropped. A wide character cut in half by the edge becomes a space, so the
// columns after it stay where they belong.
func (l Line) Window(offset int) Line {
	out := Line{Fill: l.Fill}
	skip := max(0, offset)
	// A zero-width mark, an accent for instance, belongs to the character
	// before it and is kept exactly when that character is.
	baseKept := skip == 0
	for _, span := range l.Spans {
		var kept strings.Builder
		for _, r := range Clean(span.Text) {
			w := runeWidth(r)
			switch {
			case w == 0:
				if baseKept {
					kept.WriteRune(r)
				}
			case skip >= w:
				skip -= w
				baseKept = false
			case skip > 0:
				kept.WriteString(strings.Repeat(" ", w-skip))
				skip = 0
				baseKept = false
			default:
				kept.WriteRune(r)
				baseKept = true
			}
		}
		if kept.Len() > 0 {
			out.Spans = append(out.Spans, Span{Text: kept.String(), Style: span.Style})
		}
	}
	return out
}

// Render returns the line as exactly width columns, as Fit lays it out, with
// each span's style written before it and a reset at the end. The only escape
// sequences in the result are the styles written here.
func (l Line) Render(width int) string {
	spans := l.Fit(width)
	if len(spans) == 0 {
		return ""
	}
	var b strings.Builder
	for _, span := range spans {
		b.WriteString(span.Style.sgr())
		b.WriteString(span.Text)
	}
	b.WriteString("\x1b[0m")
	return b.String()
}
