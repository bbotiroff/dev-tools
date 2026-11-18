package ui

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Committing from the pane. C opens it; nothing is committed until the
// message has been read in the box, Enter pressed, and the final question
// answered with y. The program you picked writes a message only after C and y.

// Suggester has the program you picked write a commit message from what is
// staged. app.Suggester is the real one.
type Suggester interface {
	// Programs lists the installed programs, in the order they are offered.
	Programs() []harness.Program
	// Chosen returns the program picked before, if it is still installed.
	Chosen() (harness.Program, bool)
	// Choose makes a program the one that writes the messages.
	Choose(name string) error
	// Prepare reads what is staged and makes the request of it.
	Prepare() (harness.Request, error)
	// Suggest runs the program on the request and returns its message.
	Suggest(ctx context.Context, p harness.Program, request harness.Request) (string, error)
}

// Results of the work that runs in the background, delivered through Events.
type (
	suggested struct {
		job     int
		message string
		err     error
	}
	committed struct {
		job  int
		done git.Committed
		err  error
		took time.Duration // hooks included
	}
)

// Events delivers the results of work the model started in the background.
// Run reads it beside the terminal's events.
func (m *Model) Events() <-chan tty.Event { return m.events }

// post hands a result to Run. The channel is buffered and a job posts at
// most a few times, so this never blocks a job for long.
func (m *Model) post(ev tty.Event) { m.events <- ev }

func (m *Model) stagedChanges() []git.Change {
	var staged []git.Change
	for _, change := range m.Changes {
		if change.Staged {
			staged = append(staged, change)
		}
	}
	return staged
}

func files(n int) string {
	if n == 1 {
		return "1 file"
	}
	return fmt.Sprintf("%d files", n)
}

// commitKey is what C does.
func (m *Model) commitKey() {
	switch {
	case m.scope.Kind != git.Uncommitted:
		m.flash = "Committing works in the uncommitted scope. Press u to go there."
		return
	case len(m.stagedChanges()) == 0:
		m.flash = "Nothing is staged. Stage files with Space first."
		return
	}
	if m.Opts.Suggester == nil {
		m.openCommitBox("Write the message: no program is set up to suggest one.")
		return
	}
	programs := m.Opts.Suggester.Programs()
	if len(programs) == 0 {
		m.openCommitBox("No " + strings.Join(harness.Names(), " or ") + " on your PATH: write the message.")
		return
	}
	if p, ok := m.Opts.Suggester.Chosen(); ok {
		m.askForMessage(p)
		return
	}
	m.pickProgram(programs) // the first time
}

// pickProgram asks which program writes the commit messages, from now on,
// and then asks for a message with it.
func (m *Model) pickProgram(programs []harness.Program) {
	items := make([]pickItem, len(programs))
	for i, p := range programs {
		items[i] = pickItem{label: fmt.Sprintf("%-7s %s · it sends the staged changes to %s", p.Name, p.Title, p.Provider), value: p.Name}
	}
	m.Picker = &picker{
		title: "Which program writes your commit messages?",
		items: items,
		choose: func(values []string) {
			for _, p := range programs {
				if p.Name != values[0] {
					continue
				}
				if err := m.Opts.Suggester.Choose(p.Name); err != nil {
					m.flash = "Could not keep the choice: " + err.Error()
				}
				m.askForMessage(p)
			}
		},
	}
}

// askForMessage asks whether p should write the message. The question says
// what p is given, and that is exactly what it is given on y.
func (m *Model) askForMessage(p harness.Program) {
	request, err := m.Opts.Suggester.Prepare()
	if err != nil {
		m.openCommitBox("Write the message: the staged changes could not be read (" + err.Error() + ").")
		return
	}
	size := fmt.Sprintf("%d lines", request.Lines)
	if request.Lines == 1 {
		size = "1 line"
	}
	if request.Cut {
		size += "; the first 100 KB are sent"
	}
	n := len(m.stagedChanges())
	m.Confirm = &confirmation{
		title: "Commit",
		Question: fmt.Sprintf("Commit %d staged %s. Ask %s for a message? It is given the staged changes (%s) and sends them to %s.",
			n, strings.TrimPrefix(files(n), fmt.Sprint(n)+" "), p.Name, size, p.Provider),
		keys: "y asks · n you write it · p another program · any other key cancels",
		yes: func() {
			m.openCommitBox("")
			m.startSuggest(p, request)
		},
		no:       func() { m.openCommitBox("") },
		otherKey: "p",
		other:    func() { m.pickProgram(m.Opts.Suggester.Programs()) },
	}
}

// openCommitBox opens the message box on the last message that was not
// committed, if any. note, when given, says why no agent is being asked.
func (m *Model) openCommitBox(note string) {
	n := len(m.stagedChanges())
	m.Editor = NewEditor(fmt.Sprintf("Commit message for %s · Enter when done, Esc cancels", files(n)), m.lastMessage, func(text string) {
		m.lastMessage = text
		m.askToCommit(text)
	})
	m.CommitBox, m.boxStart, m.awaitFill = true, m.lastMessage, false
	if note != "" {
		m.Editor.title = "Commit message · " + note
	}
}

// startSuggest runs the program in the background; the box stays usable.
func (m *Model) startSuggest(p harness.Program, request harness.Request) {
	ctx, cancel := context.WithCancel(context.Background())
	m.jobs++
	job := m.jobs
	m.Job, m.jobCancel, m.asking = job, cancel, p.Name
	m.awaitFill = m.Editor.Text() == ""
	suggester := m.Opts.Suggester
	m.Editor.title = "Commit message · " + p.Name + " is writing… you can type meanwhile; Esc cancels"
	go func() {
		message, err := suggester.Suggest(ctx, p, request)
		m.post(suggested{job, message, err})
	}()
}

// askToCommit is the last question before the commit. It names the hooks
// that will run, and warns first when a file that decides what they do has
// changes that are not committed.
func (m *Model) askToCommit(text string) {
	if strings.TrimSpace(text) == "" {
		m.flash = "The message is empty; nothing was committed."
		return
	}
	// You, or the agent in the tab, may have staged more while the message
	// was written. If anything staged is not as it was when the list was
	// read, down to a file's content, the question is not asked: the list is
	// shown as it is now, and the box opens again on the message.
	confirmed, err := m.src.StagedPrint()
	switch {
	case err != nil:
		m.flash = "Not committed: what is staged could not be read again: " + err.Error()
		return
	case confirmed != m.stagedPrint:
		m.load()
		m.openCommitBox("The staged files changed while the message was written; check the list, then press Enter.")
		return
	}
	n := len(m.stagedChanges())
	message := strings.Split(strings.TrimSpace(text), "\n")
	q := &confirmation{
		title:    "Commit",
		Question: fmt.Sprintf("%s as %q", files(n), tty.Truncate(strings.TrimSpace(message[0]), 60)),
		keys:     "y commits · any other key goes back to the message",
		// The commit is held to what this question was asked about.
		yes:    func() { m.startCommit(text, confirmed) },
		cancel: func() { m.openCommitBox("") },
	}
	// The whole message is in the question, as far as it fits; a longer one
	// says so first.
	const shown = 12
	if len(message) > 1 {
		q.lines = message[1:min(len(message), shown)]
	}
	if len(message) > shown {
		q.warnings = append(q.warnings, fmt.Sprintf("The message has %d lines; only the first %d are shown here. Any other key goes back to the box to read it all.", len(message), shown))
	}
	report, err := m.src.CommitHooks()
	if err != nil {
		q.warnings = append(q.warnings, "The programs this commit would run could not be listed: "+err.Error())
	}
	if len(report.Changed) > 0 {
		q.warnings = append(q.warnings, someOf(report.Changed)+" has changes that are not committed. An agent may have edited it, and your hooks run now.")
	}
	if len(report.Touched) > 0 {
		q.warnings = append(q.warnings, someOf(report.Touched)+" was changed since the agent's last turn began, and your hooks run now.")
	}
	switch {
	case len(report.Hooks)+len(report.Programs) > 0:
		q.itemsHead = "Programs this commit runs"
		for _, hook := range report.Hooks {
			q.items = append(q.items, hook.Name)
		}
		q.items = append(q.items, report.Programs...)
	case err == nil:
		q.itemsHead = "No hooks or other programs will run."
	}
	m.Confirm = q
}

// someOf names the first of several files, and how many more there are.
func someOf(paths []string) string {
	if len(paths) == 1 {
		return paths[0]
	}
	return fmt.Sprintf("%s and %d more", paths[0], len(paths)-1)
}

// startCommit makes the commit in the background. Until it is done no key
// reaches the repository; see Update. Meanwhile a box says what the hooks
// are running; see watch.go.
func (m *Model) startCommit(text, confirmed string) {
	m.jobs++
	job := m.jobs
	m.Job, m.committing = job, true
	src := m.src
	out, stopWatch := m.startWatch(job)
	started := time.Now()
	go func() {
		done, err := src.CommitStaged(text, confirmed, out)
		took := time.Since(started)
		stopWatch()
		m.post(committed{job, done, err, took})
	}()
}

// stopJob stops the program writing a message, if it still runs.
func (m *Model) stopJob() {
	if m.jobCancel != nil && !m.committing {
		m.jobCancel()
	}
}

// finish takes in a result of background work.
func (m *Model) finish(ev tty.Event) {
	switch ev := ev.(type) {
	case suggested:
		if ev.job != m.Job {
			return // cancelled, or superseded
		}
		m.Job, m.jobCancel = 0, nil
		open := m.CommitBox && m.Editor != nil
		// Only a box that was empty when the program started, and still is,
		// is filled. Your own text, a kept message, or a box opened again,
		// is never replaced.
		switch {
		case ev.err != nil && open:
			m.Editor.title = "Commit message · no suggestion: " + ev.err.Error()
		case ev.err != nil:
		case !open && m.lastMessage == "" && m.Confirm == nil:
			m.lastMessage = ev.message
			m.flash = m.asking + "'s suggestion arrived; press C to read it."
		case !open || !m.awaitFill || m.Editor.Text() != "":
			m.flash = m.asking + "'s suggestion arrived after you started writing, so your text was kept."
		default:
			m.Editor.setText(ev.message)
			m.boxStart = ev.message
			m.Editor.title = "Commit message · suggested by " + m.asking + "; read it, edit it, Enter when done"
		}
	case committed:
		if ev.job != m.Job {
			return
		}
		summary := m.watch.summary(ev.took)
		m.Job, m.committing, m.watch = 0, false, nil
		if ev.err != nil {
			// What git or a refusing hook printed, line by line: lint
			// errors and failing tests are read as lines.
			lines := []string{ev.err.Error()}
			var exit *git.ExitError
			if errors.As(ev.err, &exit) && strings.TrimSpace(exit.Stderr) != "" {
				lines = []string{fmt.Sprintf("git commit stopped (exit %d). What it printed:", exit.Code), ""}
				lines = append(lines, strings.Split(strings.TrimRight(exit.Stderr, "\n"), "\n")...)
			}
			m.load()
			m.popup = &notice{title: "Not committed", lines: lines, note: "Your message is kept: press C."}
			return
		}
		m.lastMessage = ""
		m.load()
		short := ev.done.Hash[:min(7, len(ev.done.Hash))]
		if len(ev.done.Differs) == 0 && ev.done.Warning == "" {
			m.flash = fmt.Sprintf("Committed %s: %s", short, ev.done.Subject) + summary
			return
		}
		// Made, but not exactly as confirmed: say what, so it can be looked at.
		var lines []string
		if len(ev.done.Differs) > 0 {
			lines = append(lines, "The commit is not exactly what you confirmed: these files were changed while git ran, by a hook or another program:", "")
			for _, path := range ev.done.Differs {
				lines = append(lines, "  "+path)
			}
			lines = append(lines, "")
		}
		if ev.done.Warning != "" {
			lines = append(lines, ev.done.Warning, "")
		}
		lines = append(lines, "Look at it with git show "+short+".")
		m.popup = &notice{title: "Committed " + short, lines: lines, note: ev.done.Subject}
	}
}

// commitBoxLines draws the message box across the whole width.
func (m *Model) commitBoxLines(rows, width int) []tty.Line {
	return m.Editor.View(m.Editor.height(rows), width)
}
