package tty

import (
	"bytes"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Event is something the terminal reported: Key, Paste, Resize or Hangup.
type Event interface{}

// Key is one key press. Printable keys carry only Rune; the others have a Name
// such as "enter", "esc", "tab", "backspace", "delete", "up", "down", "left",
// "right", "home", "end", "pgup" or "pgdn".
type Key struct {
	Name             string
	Rune             rune
	Ctrl, Alt, Shift bool
}

// String names the key the way the UI matches it: "q", "space", "ctrl+c",
// "alt+b", "shift+tab", "enter".
func (k Key) String() string {
	name := k.Name
	switch {
	case name != "":
	case k.Rune == ' ':
		name = "space"
	default:
		name = string(k.Rune)
	}
	prefix := ""
	if k.Ctrl {
		prefix += "ctrl+"
	}
	if k.Alt {
		prefix += "alt+"
	}
	if k.Shift {
		prefix += "shift+"
	}
	return prefix + name
}

// Paste is text the terminal delivered as one bracketed paste.
type Paste struct{ Text string }

// Resize reports the terminal's new size in columns and rows.
type Resize struct{ Width, Height int }

// Hangup means the terminal went away or the process was asked to stop.
type Hangup struct{}

// Focus reports that the terminal gained or lost keyboard focus.
type Focus struct{ In bool }

const (
	esc           = 0x1b
	pasteEnd      = "\x1b[201~"
	maxPasteBytes = 1 << 20
	maxSequence   = 64
)

// Decoder turns the bytes a terminal sends into events. Input arrives in
// arbitrary chunks, so bytes that may be the start of a longer sequence are
// held until the rest arrives or Flush says nothing more is coming.
type Decoder struct {
	pending []byte
	paste   []byte
	inPaste bool
}

// Feed consumes input and returns the events it completes.
func (d *Decoder) Feed(data []byte) []Event {
	d.pending = append(d.pending, data...)
	return d.drain(false)
}

// Pending reports whether held-back bytes would become events on Flush. An
// ESC on its own is the Escape key only if nothing follows it shortly.
func (d *Decoder) Pending() bool { return !d.inPaste && len(d.pending) > 0 }

// Flush resolves held-back bytes as they stand, once the caller has waited
// long enough to know that no continuation is coming.
func (d *Decoder) Flush() []Event {
	if d.inPaste {
		return nil
	}
	return d.drain(true)
}

func (d *Decoder) drain(final bool) []Event {
	var events []Event
	for len(d.pending) > 0 {
		if d.inPaste {
			if !d.drainPaste(&events) {
				break
			}
			continue
		}
		n, ev, pasteStart := parse(d.pending, final)
		if n == 0 {
			break // incomplete: wait for more input
		}
		d.pending = d.pending[n:]
		if pasteStart {
			d.inPaste = true
		}
		if ev != nil {
			events = append(events, ev)
		}
	}
	if len(d.pending) == 0 {
		d.pending = nil
	}
	return events
}

// drainPaste moves pasted bytes out of pending and reports whether the paste
// ended. Pasted bytes are never interpreted, so a paste cannot press keys.
func (d *Decoder) drainPaste(events *[]Event) bool {
	end := bytes.Index(d.pending, []byte(pasteEnd))
	taken := end
	if end < 0 {
		// Hold back a tail that could be the beginning of the end marker.
		taken = len(d.pending)
		for keep := min(len(pasteEnd)-1, len(d.pending)); keep > 0; keep-- {
			if strings.HasPrefix(pasteEnd, string(d.pending[len(d.pending)-keep:])) {
				taken = len(d.pending) - keep
				break
			}
		}
	}
	if room := maxPasteBytes - len(d.paste); room > 0 {
		d.paste = append(d.paste, d.pending[:min(taken, room)]...)
	}
	if end < 0 {
		d.pending = d.pending[taken:]
		return false
	}
	*events = append(*events, Paste{Text: string(d.paste)})
	d.paste, d.inPaste = nil, false
	d.pending = d.pending[end+len(pasteEnd):]
	return true
}

// parse reads one event from the start of buf. It returns the number of bytes
// consumed (0 if buf is an incomplete sequence), the event (nil for sequences
// the plugin ignores) and whether a bracketed paste begins.
func parse(buf []byte, final bool) (n int, ev Event, pasteStart bool) {
	if buf[0] != esc {
		n, ev = parseKey(buf, final)
		return n, ev, false
	}
	escape := Key{Name: "esc"}
	if len(buf) == 1 {
		if final {
			return 1, escape, false
		}
		return 0, nil, false
	}
	switch buf[1] {
	case '[':
		n, ev, pasteStart, complete := parseCSI(buf)
		if complete {
			return n, ev, pasteStart
		}
		if final {
			// A sequence that was cut off is thrown away whole. Reading its
			// bytes as keys would press "[" and whatever followed.
			return len(buf), nil, false
		}
		return 0, nil, false
	case 'O':
		if len(buf) < 3 {
			if final {
				return len(buf), nil, false
			}
			return 0, nil, false
		}
		if name, ok := cursorKeys[buf[2]]; ok {
			return 3, Key{Name: name}, false
		}
		return 3, nil, false
	case esc:
		return 1, escape, false
	default:
		n, ev := parseKey(buf[1:], final)
		if n == 0 {
			return 0, nil, false
		}
		key := ev.(Key)
		key.Alt = true
		return n + 1, key, false
	}
}

var cursorKeys = map[byte]string{'A': "up", 'B': "down", 'C': "right", 'D': "left", 'H': "home", 'F': "end"}

var tildeKeys = map[string]string{"1": "home", "7": "home", "4": "end", "8": "end", "3": "delete", "5": "pgup", "6": "pgdn"}

// parseCSI reads a control sequence: ESC [ parameters intermediates final.
func parseCSI(buf []byte) (n int, ev Event, pasteStart, complete bool) {
	i := 2
	for i < len(buf) && buf[i] >= 0x30 && buf[i] <= 0x3f {
		i++
	}
	params := string(buf[2:i])
	for i < len(buf) && buf[i] >= 0x20 && buf[i] <= 0x2f {
		i++
	}
	if i >= len(buf) {
		if len(buf) > maxSequence {
			return len(buf), nil, false, true // not a sequence any terminal sends: drop it
		}
		return 0, nil, false, false
	}
	final := buf[i]
	n = i + 1
	if final < 0x40 || final > 0x7e {
		return i, nil, false, true // malformed: drop up to the offending byte
	}

	code, modifier, _ := strings.Cut(params, ";")
	var key Key
	switch {
	case final == '~' && code == "200":
		return n, nil, true, true
	case final == '~':
		key.Name = tildeKeys[code]
	case final == 'Z':
		return n, Key{Name: "tab", Shift: true}, false, true
	case params == "" && final == 'I':
		return n, Focus{In: true}, false, true
	case params == "" && final == 'O':
		return n, Focus{In: false}, false, true
	default:
		key.Name = cursorKeys[final]
	}
	if key.Name == "" {
		return n, nil, false, true // focus, mouse and status reports, and anything else unknown
	}
	if bits, err := strconv.Atoi(modifier); err == nil && bits > 0 {
		bits--
		key.Shift, key.Alt, key.Ctrl = bits&1 != 0, bits&2 != 0, bits&4 != 0
	}
	return n, key, false, true
}

// parseKey reads one key that is not an escape sequence.
func parseKey(buf []byte, final bool) (int, Event) {
	switch b := buf[0]; {
	case b == '\r':
		return 1, Key{Name: "enter"}
	case b == '\t':
		return 1, Key{Name: "tab"}
	case b == 0x7f, b == 0x08:
		return 1, Key{Name: "backspace"}
	case b == 0x00:
		return 1, Key{Rune: ' ', Ctrl: true}
	case b < esc:
		return 1, Key{Rune: rune('a' + b - 1), Ctrl: true} // ctrl+a .. ctrl+z
	case b < 0x20:
		return 1, Key{Rune: rune(b + 0x40), Ctrl: true} // ctrl+\ ctrl+] ctrl+^ ctrl+_
	}
	if !final && !utf8.FullRune(buf) {
		return 0, nil
	}
	r, size := utf8.DecodeRune(buf) // invalid bytes decode as U+FFFD, one at a time
	return size, Key{Rune: r}
}
