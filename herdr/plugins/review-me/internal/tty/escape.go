package tty

import "strings"

// Escapes recognises the terminal escape sequences in text that arrives a
// piece at a time, such as what a program prints: a sequence may be split
// across writes. Each byte is given to Plain in order.
type Escapes struct{ state escapeState }

// escapeState is where the text is in an escape sequence.
type escapeState int

const (
	plainText escapeState = iota
	afterEscape
	inCSI    // ESC [ … until a final byte
	inString // ESC ] (OSC) and ESC P, X, ^, _ … until BEL or ESC \
	inStringAfterEscape
)

// Plain reports whether b is plain text rather than part of an escape
// sequence.
func (e *Escapes) Plain(b byte) bool {
	switch e.state {
	case afterEscape:
		switch b {
		case '[':
			e.state = inCSI
		case ']', 'P', 'X', '^', '_':
			e.state = inString
		default:
			e.state = plainText // a two-byte sequence
		}
		return false
	case inCSI:
		if b >= 0x40 && b <= 0x7e {
			e.state = plainText
		}
		return false
	case inString:
		switch b {
		case 0x07:
			e.state = plainText
		case 0x1b:
			e.state = inStringAfterEscape
		}
		return false
	case inStringAfterEscape:
		if b == '\\' {
			e.state = plainText
		} else {
			e.state = inString
		}
		return false
	}
	if b == 0x1b {
		e.state = afterEscape
		return false
	}
	return true
}

// StripEscapes returns s without its terminal escape sequences. Other control
// characters stay: Clean shows them.
func StripEscapes(s string) string {
	var e Escapes
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if e.Plain(s[i]) {
			out = append(out, s[i])
		}
	}
	return string(out)
}

// Printed is what a program printed, as it reads once printed: without its
// escape sequences, and with a line it rewrote after a carriage return (a
// progress counter, say) holding only its last text.
func Printed(s string) string {
	lines := strings.Split(StripEscapes(s), "\n")
	for i, line := range lines {
		if !strings.Contains(line, "\r") {
			continue
		}
		last := ""
		for _, part := range strings.Split(line, "\r") {
			if part != "" {
				last = part
			}
		}
		lines[i] = last
	}
	return strings.Join(lines, "\n")
}
