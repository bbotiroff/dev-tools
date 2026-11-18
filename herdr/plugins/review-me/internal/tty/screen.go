package tty

import (
	"bytes"
	"io"
	"strconv"
)

// Screen paints frames of already rendered lines, rewriting only the rows that
// differ from the previous frame.
type Screen struct {
	out   io.Writer
	prev  []string
	clear bool
}

// NewScreen returns a screen that writes to out.
func NewScreen(out io.Writer) *Screen { return &Screen{out: out} }

// Reset forgets the previous frame, so the next Draw clears and repaints
// everything. Needed after a resize.
func (s *Screen) Reset() {
	s.prev = nil
	s.clear = true
}

// Draw paints lines, one per row from the top. Each line must already be
// exactly as wide as the terminal.
func (s *Screen) Draw(lines []string) {
	var frame bytes.Buffer
	if s.clear {
		frame.WriteString("\x1b[2J")
		s.clear = false
	}
	moveTo := func(row int) {
		frame.WriteString("\x1b[")
		frame.WriteString(strconv.Itoa(row + 1))
		frame.WriteString(";1H")
	}
	for row, line := range lines {
		if row < len(s.prev) && s.prev[row] == line {
			continue
		}
		moveTo(row)
		frame.WriteString(line)
	}
	for row := len(lines); row < len(s.prev); row++ {
		moveTo(row)
		frame.WriteString("\x1b[2K")
	}
	s.prev = append(s.prev[:0], lines...)
	if frame.Len() > 0 {
		s.out.Write(frame.Bytes())
	}
}
