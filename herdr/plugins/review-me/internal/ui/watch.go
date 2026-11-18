package ui

import (
	"context"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// While a commit runs, a box says what your hooks are running: how many,
// which, for how long, and the last lines they printed. The pane starts git
// in its own process group, so git and everything your hooks start are among
// the pane's foreground processes, which Herdr lists. Nothing is stored: what
// the box shows is dropped when the commit is done.

// ProgramLister says what runs in the review pane: git and what your hooks
// start, while a commit is made. app.Programs is the real one.
type ProgramLister interface {
	Running() ([]herdr.Process, error)
}

// CommitPollInterval is how often the box asks what runs while a commit is
// made. A variable so that tests can shorten it.
var CommitPollInterval = 250 * time.Millisecond

const (
	maxRunningShown  = 8
	maxFinishedShown = 4
	maxOutputShown   = 6
	// maxOutputLine bounds the line being printed, for output that never
	// ends a line.
	maxOutputLine = 4 << 10
)

var spinner = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}

// interpreters run the script named after them; the script is what is named.
var interpreters = map[string]bool{"node": true, "python": true, "python3": true, "ruby": true, "perl": true,
	"sh": true, "bash": true, "zsh": true, "dash": true, "bun": true, "deno": true}

// commitProgress is one report of the commit's watch.
type commitProgress struct {
	job       int
	elapsed   time.Duration // since the commit started
	asked     bool          // Herdr was asked what runs, and answered
	processes []herdr.Process
	err       error // Herdr refused; it is not asked again
	output    []string
}

// seenProgram is a program the watch saw running.
type seenProgram struct {
	pid   int
	label string
	since time.Duration // when it was first seen, from the start of the commit
	took  time.Duration // once it is gone
}

// commitWatch is what the box shows. It is only touched from Update; the
// watch's goroutine sends it copies.
type commitWatch struct {
	files    int
	watched  bool // there is a Herdr to ask what runs
	ticks    int
	elapsed  time.Duration
	running  map[int]*seenProgram
	finished []seenProgram
	output   []string
	err      string // what Herdr said when it refused
}

// Progress delivers what the commit's watch reports. Run reads it beside the
// terminal's events and the results of background work.
func (m *Model) Progress() <-chan tty.Event { return m.progress }

// startWatch opens the box for job and starts asking what runs. It returns
// the writer the commit prints to, and a function that stops the asking and
// returns once it has stopped, so that no report follows the result.
func (m *Model) startWatch(job int) (io.Writer, func()) {
	lister := m.Opts.Programs
	m.watch = &commitWatch{files: len(m.stagedChanges()), watched: lister != nil, running: map[int]*seenProgram{}}
	out := &liveOutput{}
	progress, interval := m.progress, CommitPollInterval
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	start := time.Now()
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		var refused error
		for {
			report := commitProgress{job: job, elapsed: time.Since(start), output: out.lines()}
			if lister != nil && refused == nil {
				report.processes, refused = lister.Running()
				report.asked = refused == nil
			}
			report.err = refused
			select {
			case progress <- report:
			default: // the last report has not been taken yet; this one is dropped
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return out, func() { cancel(); <-stopped }
}

// seeProgress takes in a report of the watch.
func (m *Model) seeProgress(ev commitProgress) {
	w := m.watch
	if w == nil || ev.job != m.Job {
		return // a report from a commit that is done
	}
	w.ticks++
	w.elapsed, w.output = ev.elapsed, ev.output
	if ev.err != nil {
		w.err = ev.err.Error()
		return
	}
	if !ev.asked {
		return
	}
	now := map[int]bool{}
	for _, p := range ev.processes {
		if isTheCommit(p) {
			continue // the title says it
		}
		now[p.PID] = true
		if w.running[p.PID] == nil {
			w.running[p.PID] = &seenProgram{pid: p.PID, label: programLabel(p), since: ev.elapsed}
		}
	}
	var ended []seenProgram
	for pid, seen := range w.running {
		if !now[pid] {
			seen.took = ev.elapsed - seen.since
			ended = append(ended, *seen)
			delete(w.running, pid)
		}
	}
	w.finished = append(w.finished, inOrder(ended)...)
}

// summary ends the message of a commit that was made: how many programs ran,
// and how long it took. It is empty when the watch saw none.
func (w *commitWatch) summary(took time.Duration) string {
	if w == nil || !w.watched {
		return ""
	}
	n := len(w.running) + len(w.finished)
	switch n {
	case 0:
		return ""
	case 1:
		return " · 1 program ran in " + shortDuration(took)
	}
	return fmt.Sprintf(" · %d programs ran in %s", n, shortDuration(took))
}

// content is the box: title, body, and the line that must never be cut.
func (w *commitWatch) content(inner int) (title string, body, tail []modalLine) {
	blank := modalLine{}
	title = fmt.Sprintf("Committing %s · %s", files(w.files), shortDuration(w.elapsed))
	body = append(body, blank)
	switch {
	case !w.watched:
		body = append(body, wrapped("Which programs are running can only be seen inside Herdr.", inner)...)
	case w.err != "":
		body = append(body, wrapped("Could not ask Herdr what is running: "+w.err, inner)...)
	default:
		running := make([]seenProgram, 0, len(w.running))
		for _, seen := range w.running {
			running = append(running, *seen)
		}
		running = inOrder(running)
		shown := running[:min(len(running), maxRunningShown)]
		finished := w.finished[max(0, len(w.finished)-maxFinishedShown):]
		width := labelWidth(append(append([]seenProgram{}, shown...), finished...), inner)

		body = append(body, modalLine{fmt.Sprintf("Running now · %d", len(running)), titleStyle})
		frame := spinner[w.ticks%len(spinner)]
		for _, seen := range shown {
			body = append(body, programLine(frame, seen.label, w.elapsed-seen.since, width))
		}
		if more := len(running) - len(shown); more > 0 {
			body = append(body, modalLine{fmt.Sprintf("  and %d more", more), modalKeys})
		}
		if len(w.finished) > 0 {
			body = append(body, blank, modalLine{fmt.Sprintf("Finished · %d", len(w.finished)), titleStyle})
			for _, seen := range finished {
				body = append(body, programLine("·", seen.label, seen.took, width))
			}
		}
	}
	if len(w.output) > 0 {
		body = append(body, blank, modalLine{"Output", titleStyle})
		for _, line := range w.output {
			body = append(body, modalLine{"  " + tty.Truncate(line, inner-2), tty.Style{}})
		}
	}
	tail = []modalLine{blank, {"Keys wait until the commit is done.", modalKeys}}
	return title, body, tail
}

func wrapped(text string, inner int) []modalLine {
	var out []modalLine
	for _, row := range tty.Wrap(text, inner) {
		out = append(out, modalLine{row, tty.Style{}})
	}
	return out
}

// labelWidth is how wide the names are laid out, so that the times line up:
// the widest name shown, but never so wide that a time no longer fits.
func labelWidth(shown []seenProgram, inner int) int {
	width := 0
	for _, seen := range shown {
		width = max(width, tty.Width(seen.label))
	}
	return max(1, min(width, inner-4-2-6))
}

// programLine is one program: a mark, its name and how long it ran.
func programLine(mark, label string, d time.Duration, width int) modalLine {
	label = tty.Truncate(label, width)
	label += strings.Repeat(" ", max(0, width-tty.Width(label)))
	return modalLine{fmt.Sprintf("  %s %s  %5s", mark, label, shortDuration(d)), tty.Style{}}
}

// inOrder sorts programs by when they were first seen, then by process id:
// a hook comes before what it starts.
func inOrder(programs []seenProgram) []seenProgram {
	sort.Slice(programs, func(i, j int) bool {
		if programs[i].since != programs[j].since {
			return programs[i].since < programs[j].since
		}
		return programs[i].pid < programs[j].pid
	})
	return programs
}

// shortDuration says how long, to a tenth of a second under ten seconds.
func shortDuration(d time.Duration) string {
	d = max(d, 0)
	switch {
	case d < 10*time.Second:
		return fmt.Sprintf("%.1fs", d.Seconds())
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	}
	return fmt.Sprintf("%dm%02ds", int(d.Minutes()), int(d.Seconds())%60)
}

// commandWords is a process's command line as words. Herdr gives argv when it
// can split it, and otherwise the whole command line as argv0.
func commandWords(p herdr.Process) []string {
	switch {
	case len(p.Argv) > 0:
		return p.Argv
	case p.Argv0 != "":
		return strings.Fields(p.Argv0)
	case p.Name != "":
		return []string{p.Name}
	}
	return nil
}

// isTheCommit reports whether p is git making the commit the pane started.
func isTheCommit(p herdr.Process) bool { return git.IsCommitProcess(commandWords(p)) }

// programLabel names a program the way you would: a hook by its name, a
// script by its own name rather than its interpreter's, and anything else by
// its file name, each followed by its arguments.
func programLabel(p herdr.Process) string {
	words := commandWords(p)
	if len(words) == 0 {
		return fmt.Sprintf("process %d", p.PID)
	}
	script, rest := words[0], words[1:]
	if base := filepath.Base(words[0]); interpreters[base] || strings.HasPrefix(base, "python") {
		for i, word := range words[1:] {
			if !strings.HasPrefix(word, "-") {
				script, rest = word, words[i+2:]
				break
			}
		}
	}
	name := script
	if !strings.ContainsAny(script, " \t") { // not a command string, as after sh -c
		name = filepath.Base(script)
	}
	if slices.Contains(git.CommitHookNames, name) {
		return name + " hook"
	}
	return strings.Join(append([]string{name}, rest...), " ")
}

// liveOutput is what git and the hooks print, kept as the box shows it: the
// last lines, with terminal escape sequences taken out, and a line rewritten
// after a carriage return showing its latest text. What is left is cleaned
// when it is drawn. The commit writes to it from one goroutine; the watch
// reads it from another.
type liveOutput struct {
	mu      sync.Mutex
	done    []string // the last complete lines
	current []byte   // the line being printed
	// restart is set by a carriage return: the next text replaces the line.
	// Until then the line keeps showing, and "\r\n" ends it as it is.
	restart bool
	state   escapeState
}

// escapeState is where the writer is in a terminal escape sequence, which may
// arrive split across writes.
type escapeState int

const (
	plainText escapeState = iota
	afterEscape
	inCSI    // ESC [ … until a final byte
	inString // ESC ] (OSC) and ESC P, X, ^, _ … until BEL or ESC \
	inStringAfterEscape
)

func (o *liveOutput) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, b := range p {
		switch o.state {
		case afterEscape:
			switch b {
			case '[':
				o.state = inCSI
			case ']', 'P', 'X', '^', '_':
				o.state = inString
			default:
				o.state = plainText // a two-byte sequence
			}
		case inCSI:
			if b >= 0x40 && b <= 0x7e {
				o.state = plainText
			}
		case inString:
			switch b {
			case 0x07:
				o.state = plainText
			case 0x1b:
				o.state = inStringAfterEscape
			}
		case inStringAfterEscape:
			if b == '\\' {
				o.state = plainText
			} else {
				o.state = inString
			}
		default:
			switch b {
			case 0x1b:
				o.state = afterEscape
			case '\n':
				o.endLine()
			case '\r':
				o.restart = true
			default:
				if o.restart {
					o.current, o.restart = o.current[:0], false
				}
				if len(o.current) < maxOutputLine {
					o.current = append(o.current, b)
				}
			}
		}
	}
	return len(p), nil
}

func (o *liveOutput) endLine() {
	line := string(o.current)
	o.current, o.restart = o.current[:0], false
	if strings.TrimSpace(line) == "" {
		return
	}
	o.done = append(o.done, line)
	if len(o.done) > maxOutputShown {
		o.done = o.done[len(o.done)-maxOutputShown:]
	}
}

// lines returns the last lines printed, the one still being printed included.
func (o *liveOutput) lines() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	lines := append([]string(nil), o.done...)
	if strings.TrimSpace(string(o.current)) != "" {
		lines = append(lines, string(o.current))
	}
	return lines[max(0, len(lines)-maxOutputShown):]
}
