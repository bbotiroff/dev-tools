//go:build darwin || linux

package tty

import (
	"errors"
	"os"
	"os/signal"
	"syscall"
	"time"

	"golang.org/x/term"
)

const (
	// How long an ESC may stand alone before it counts as the Escape key.
	// Escape sequences arrive in one burst, so a short wait is enough.
	escTimeout = 50 * time.Millisecond

	// Alternate screen, hide cursor, bracketed paste, focus reports, clear.
	enterScreen = "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1004h\x1b[2J"
	leaveScreen = "\x1b[?1004l\x1b[?2004l\x1b[?25h\x1b[?1049l"
)

// Terminal is the pane's terminal in raw mode: it delivers events and paints
// frames. Close must be called to give the terminal back in a usable state.
type Terminal struct {
	in, out *os.File
	state   *term.State
	screen  *Screen
	input   chan []byte
	events  chan Event
	signals chan os.Signal
	stop    chan struct{}
	closed  bool
}

// Open puts the terminal on stdin/stdout into raw mode and starts reading it.
func Open() (*Terminal, error) {
	in, out := os.Stdin, os.Stdout
	if !term.IsTerminal(int(in.Fd())) || !term.IsTerminal(int(out.Fd())) {
		return nil, errors.New("not a terminal: the pane must be opened by Herdr")
	}
	state, err := term.MakeRaw(int(in.Fd()))
	if err != nil {
		return nil, err
	}
	t := &Terminal{
		in:      in,
		out:     out,
		state:   state,
		screen:  NewScreen(out),
		input:   make(chan []byte),
		events:  make(chan Event),
		signals: make(chan os.Signal, 4),
		stop:    make(chan struct{}),
	}
	out.WriteString(enterScreen)
	// Herdr sends SIGHUP then SIGTERM when the pane closes.
	signal.Notify(t.signals, syscall.SIGWINCH, syscall.SIGHUP, syscall.SIGTERM, syscall.SIGINT)
	go t.read()
	go t.pump()
	return t, nil
}

// Events delivers keys, pastes, resizes and a final Hangup.
func (t *Terminal) Events() <-chan Event { return t.events }

// Size is the terminal's current size in columns and rows.
func (t *Terminal) Size() (width, height int) {
	width, height, err := term.GetSize(int(t.out.Fd()))
	if err != nil {
		return 80, 24
	}
	return width, height
}

// Draw paints lines from the top of the screen, each rendered to width columns.
func (t *Terminal) Draw(lines []Line, width int) {
	rendered := make([]string, len(lines))
	for i, line := range lines {
		rendered[i] = line.Render(width)
	}
	t.screen.Draw(rendered)
}

// Invalidate makes the next Draw repaint everything, as needed after a resize.
func (t *Terminal) Invalidate() { t.screen.Reset() }

// Close restores the terminal. It is safe to call more than once.
func (t *Terminal) Close() {
	if t.closed {
		return
	}
	t.closed = true
	signal.Stop(t.signals)
	close(t.stop)
	t.out.WriteString(leaveScreen)
	term.Restore(int(t.in.Fd()), t.state)
}

// read forwards raw input. A read blocked on stdin cannot be interrupted, so
// this goroutine simply ends with the process.
func (t *Terminal) read() {
	defer close(t.input)
	buf := make([]byte, 4096)
	for {
		n, err := t.in.Read(buf)
		if n > 0 {
			select {
			case t.input <- append([]byte(nil), buf[:n]...):
			case <-t.stop:
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// pump turns input and signals into events.
func (t *Terminal) pump() {
	defer close(t.events)
	var decoder Decoder
	flush := time.NewTimer(escTimeout)
	flush.Stop()
	defer flush.Stop()

	send := func(events ...Event) bool {
		for _, ev := range events {
			select {
			case t.events <- ev:
			case <-t.stop:
				return false
			}
		}
		return true
	}

	for {
		select {
		case <-t.stop:
			return
		case chunk, ok := <-t.input:
			if !ok {
				send(Hangup{}) // stdin closed: the pane is gone
				return
			}
			if !send(decoder.Feed(chunk)...) {
				return
			}
			if decoder.Pending() {
				flush.Reset(escTimeout)
			} else {
				flush.Stop()
			}
		case <-flush.C:
			if !send(decoder.Flush()...) {
				return
			}
		case sig := <-t.signals:
			if sig != syscall.SIGWINCH {
				send(Hangup{})
				return
			}
			width, height := t.Size()
			if !send(Resize{Width: width, Height: height}) {
				return
			}
		}
	}
}
