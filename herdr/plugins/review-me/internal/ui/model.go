// Package ui is the review pane's screen: a model that is updated by terminal
// events and rendered to lines. It never touches the terminal or git itself,
// so all of its behaviour can be tested without either.
package ui

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// commitLimit is how far back the commit picker looks.
const commitLimit = 200

const (
	noBaseMessage = "No base branch found.\n" +
		"Press B to pick what to compare with, or set base_branch in the config."
	noTurnMessage = "No turn recorded yet for this repository.\n" +
		"A snapshot is taken each time an agent starts a turn here."
	noCommitsMessage = "This repository has no commits yet."
)

// Options configure a Model.
type Options struct {
	Version      string
	DefaultScope git.Kind      // the scope shown first
	BaseBranch   string        // what the branch scope compares with; empty means detect it
	DiffView     string        // "auto", "unified" or "split"; empty means auto
	Problem      string        // shown instead of the list: a bad config, or not a repository
	Comments     *review.Store // where comments are kept; nil keeps them in memory
	Sender       Sender        // hands comments to an agent; nil when the pane runs outside Herdr
	ReviewPrefix string        // placed above the comments when they are sent
	Suggester    Suggester     // has the program you picked suggest a commit message; nil: you write it
	Programs     ProgramLister // says what runs in the pane while a commit is made; nil outside Herdr
}

// focusArea is the part of the screen the movement keys act on.
type focusArea int

const (
	FocusList focusArea = iota
	focusDiff
)

// Model is the state of the review pane.
type Model struct {
	src    Source
	Opts   Options
	Width  int
	height int

	scope       git.Scope
	base        string // what the branch scope compares with, once known
	from, to    string // the picked commits, oldest and newest
	commitLabel string

	Changes []git.Change // in the order the tree lists them
	Cursor  int          // the selected file, the one whose diff is shown
	top     int
	Folded  map[RowID]bool // the folders shut in the list
	widest  int            // columns the list's longest row needs to be drawn whole
	onRow   RowID          // the folder or heading the list cursor is on; noRow when it is on the selected file
	// The row a selection of rows in the list began on; noRow when nothing
	// is selected. Staging acts on every file of the selection.
	listAnchor RowID
	notice     string // shown instead of the list
	failed     bool   // the notice is an error

	Focus    focusArea
	viewMode viewMode
	diffs    map[string]*fileDiff // loaded diffs of the current list, by list entry
	previous map[string]*fileDiff // the diffs of the list before this one, reused if unchanged
	Shown    *fileDiff            // the selected file's diff, while it is on screen
	Line     *diff.Line           // the cursor in the diff
	restore  position             // where the cursor belongs once the diff is loaded again
	diffTop  int
	scrollX  int
	// reveal is set when the cursor was put on its line by a jump, not moved
	// to it line by line: if that line is off screen, it is drawn with lines
	// above it to read it by.
	reveal bool

	comments *review.Store
	anchor   *diff.Line // where a selection began; nil when nothing is selected
	current  int        // id of the comment last written or gone to; it wins when several cover a line

	// At most one of these is open at a time. Each takes the keys while it is.
	Editor  *Editor
	Confirm *confirmation
	Picker  *picker
	help    bool

	flash string // a one-off message in the footer, gone at the next key

	events    chan tty.Event // results of work running in the background
	progress  chan tty.Event // what the commit's watch reports; see watch.go
	CommitBox bool           // the editor is the commit message box
	boxStart  string         // what the box held when it opened or was last filled
	// The message last written and not committed, offered again on the next C.
	lastMessage string

	// Background work: at most one job at a time, by number, so that a late
	// result of a job that was cancelled is recognised and dropped.
	jobs, Job  int
	jobCancel  func()
	asking     string  // the program writing a message
	committing bool    // a commit is running; no key reaches the repository
	popup      *notice // a box of text any key closes
	awaitFill  bool    // the box was empty when the agent was asked, and may be filled
	// A fingerprint of what was staged when the list was last read; the
	// final question is asked only while it still holds.
	stagedPrint string
	// What the box says the running commit's hooks are doing; see watch.go.
	watch *commitWatch
}

// New returns a model reading from src. With Options.Problem set, src may be nil.
func New(src Source, opts Options) *Model {
	m := &Model{src: src, Opts: opts, diffs: map[string]*fileDiff{}, Folded: map[RowID]bool{}, comments: opts.Comments,
		events: make(chan tty.Event, 8), progress: make(chan tty.Event, 1)}
	if m.comments == nil {
		m.comments, _ = review.Open("") // in memory; opening without a path cannot fail
	}
	switch opts.DiffView {
	case "unified":
		m.viewMode = viewUnified
	case "split":
		m.viewMode = viewSplit
	}
	return m
}

// Init loads the first scope.
func (m *Model) Init() {
	if m.Opts.Problem == "" {
		m.show(m.Opts.DefaultScope)
	}
	m.sync()
}

// Update applies one terminal event and reports whether the program should end.
func (m *Model) Update(ev tty.Event) (quit bool) {
	switch ev := ev.(type) {
	case suggested, committed:
		m.finish(ev)
	case commitProgress:
		m.seeProgress(ev)
	case tty.Hangup:
		m.keepDraft()
		return true
	case tty.Resize:
		m.Width, m.height = ev.Width, ev.Height
	case tty.Focus:
		// Coming back from the agent's pane is when the list is most likely stale.
		if ev.In && !m.busy() && m.Opts.Problem == "" {
			m.refresh()
		}
	case tty.Paste:
		// Pasted text is text where text is being typed, and nothing elsewhere:
		// it is never a series of key presses.
		switch {
		case m.Editor != nil:
			m.Editor.Paste(ev.Text)
		case m.Picker != nil:
			m.Picker.paste(ev.Text)
		}
	case tty.Key:
		name := ev.String()
		m.flash = ""
		switch {
		case name == "ctrl+c":
			m.keepDraft()
			return true
		case m.committing:
			// A commit is running, hooks and all. Nothing else may reach the
			// repository until it is done.
			m.flash = "A commit is running; your hooks may take a while."
		case m.popup != nil:
			// The key that closes it is not acted on, unless it is the one key
			// the box offers.
			popup := m.popup
			m.popup = nil
			if popup.action != nil && name == popup.action.key {
				popup.action.run()
			}
		case m.Editor != nil:
			if current := m.Editor; current.Key(ev) && m.Editor == current {
				m.Editor = nil
				if m.CommitBox {
					m.CommitBox = false
					empty := strings.TrimSpace(current.Text()) == ""
					if name == "esc" || empty {
						m.lastMessage = current.Text()
						m.stopJob()
					}
					if name == "enter" && empty {
						m.flash = "The message is empty; nothing was committed."
					}
				}
			}
		case m.Confirm != nil:
			question := m.Confirm
			m.Confirm = nil
			switch {
			case name == "y":
				question.yes()
			case name == "n" && question.no != nil:
				question.no()
			case name == question.otherKey && question.other != nil:
				question.other()
			case question.cancel != nil:
				question.cancel()
			}
		case m.help:
			m.help = false
		case m.Picker != nil:
			if current := m.Picker; current.key(ev, m.bodyHeight()) && m.Picker == current {
				m.Picker = nil
				if current.cancelled && current.cancel != nil {
					current.cancel()
				}
			}
		case name == "q":
			return true
		case m.Opts.Problem != "":
		case m.globalKey(name):
		case m.Focus == focusDiff:
			m.diffKey(name)
		default:
			m.listKey(name)
		}
	}
	m.sync()
	return false
}

// keepDraft saves a comment that is being typed when the program is about to
// end: the pane was closed or toggled away, or Ctrl+C was pressed. What was
// typed is kept rather than lost; Esc is the way to discard it.
func (m *Model) keepDraft() {
	m.Confirm = nil // a question is never answered by closing the pane
	switch {
	case m.Editor != nil && m.CommitBox:
		// A commit message is never acted on by closing the pane.
		m.lastMessage, m.Editor, m.CommitBox = m.Editor.Text(), nil, false
		m.stopJob()
	case m.Editor != nil:
		m.Editor.commit()
		m.Editor = nil
	}
}

// globalKey handles the keys that mean the same wherever the cursor is.
func (m *Model) globalKey(name string) bool {
	switch name {
	case "u":
		m.show(git.Uncommitted)
	case "b":
		m.show(git.Branch)
	case "t":
		m.show(git.LastTurn)
	case "g":
		m.show(git.Commits)
	case "B":
		m.pickBase()
	case "G":
		m.pickCommits()
	case "r":
		m.refresh()
	case "|":
		m.viewMode = (m.viewMode + 1) % 3
	case "tab":
		if len(m.Changes) > 0 {
			m.Focus = focusDiff - m.Focus
		}
	case "l":
		m.listComments()
	case "n":
		m.stepComment(1)
	case "N":
		m.stepComment(-1)
	case "?":
		m.help = true
	case "s":
		m.send()
	case "C":
		m.commitKey()
	case "x":
		m.clearSent()
	default:
		return false
	}
	return true
}

// busy reports whether something that takes the keys is open.
func (m *Model) busy() bool {
	// A running commit counts: nothing else may reach the repository meanwhile.
	return m.Editor != nil || m.Confirm != nil || m.Picker != nil || m.help || m.popup != nil || m.committing
}

// listKey moves through the rows of the tree, folders and files alike, and
// folds and unfolds folders.
func (m *Model) listKey(name string) {
	rows := m.ListRows()
	if len(rows) == 0 {
		return
	}
	at := m.ListAt(rows)
	row := rows[at]
	switch name {
	case "j", "down":
		m.moveTo(rows, at+1)
	case "k", "up":
		m.moveTo(rows, at-1)
	case "pgdn":
		m.moveTo(rows, at+max(1, m.bodyHeight()))
	case "pgup":
		m.moveTo(rows, at-max(1, m.bodyHeight()))
	case "home":
		m.moveTo(rows, 0)
	case "end":
		m.moveTo(rows, len(rows)-1)
	case "enter":
		switch {
		case row.Dir != "":
			m.fold(row.key, !m.Folded[row.key])
		case row.File >= 0:
			m.Focus = focusDiff
		}
	case "space":
		m.stageKey(rows, at)
	case "v":
		if m.listAnchor != noRow {
			m.listAnchor = noRow
		} else {
			m.listAnchor = row.key
		}
	case "esc":
		m.listAnchor = noRow
	case "right":
		switch {
		case row.Dir == "": // a file or a heading has nothing to unfold
		case m.Folded[row.key]:
			m.fold(row.key, false)
		default:
			m.moveTo(rows, at+1) // into the folder
		}
	case "left":
		if row.Dir != "" && !m.Folded[row.key] {
			m.fold(row.key, true)
			return
		}
		// From a file, or a folder already shut, to the folder it is in.
		for i := at - 1; i >= 0; i-- {
			if rows[i].Dir != "" && rows[i].Depth < row.Depth {
				m.moveTo(rows, i)
				return
			}
		}
	}
}

func (m *Model) diffKey(name string) {
	switch name {
	case "esc":
		if m.anchor != nil {
			m.anchor = nil // first drop the selection
		} else {
			m.Focus = FocusList
		}
		return
	case "v":
		if m.anchor != nil {
			m.anchor = nil
		} else {
			m.anchor = m.Line
		}
		return
	case "c":
		m.startComment()
		return
	case "e":
		m.editComment()
		return
	case "d":
		m.deleteComment()
		return
	case "f":
		m.selectFile(m.Cursor + 1)
		return
	case "F":
		m.selectFile(m.Cursor - 1)
		return
	case "left":
		m.scrollX -= scrollStep // kept in range by sync
		return
	case "right":
		m.scrollX += scrollStep
		return
	}
	if m.Shown == nil {
		return
	}
	rows := m.rows()
	at := rowIndex(rows, m.Line)
	if at < 0 {
		return
	}
	switch name {
	case "j", "down":
		at = stepLines(rows, at, 1)
	case "k", "up":
		at = stepLines(rows, at, -1)
	case "pgdn":
		at = stepLines(rows, at, max(1, m.bodyHeight()-1))
	case "pgup":
		at = stepLines(rows, at, -max(1, m.bodyHeight()-1))
	case "home":
		at = stepLines(rows, -1, 1)
	case "end":
		at = stepLines(rows, len(rows), -1)
	case "]":
		if next := nextChange(rows, at); next >= 0 {
			at, m.reveal = next, true
		}
	case "[":
		// To the top of this change first, and from there to the one before.
		if previous := previousChange(rows, at); previous >= 0 {
			at, m.reveal = previous, true
		}
	}
	m.Line = rows[at].line()
}

// selectFile moves the list cursor to a file. A different file starts at its
// own top.
func (m *Model) selectFile(index int) {
	m.onRow = noRow
	index = max(0, min(len(m.Changes)-1, index))
	if index == m.Cursor {
		return
	}
	m.Cursor = index
	m.Line, m.anchor, m.restore = nil, nil, position{}
	m.diffTop, m.scrollX = 0, 0
}

// refresh reloads the current scope, keeping the place.
func (m *Model) refresh() {
	if m.scope.Kind == git.Commits && m.from == "" {
		return // nothing has been picked yet, so there is nothing to reload
	}
	m.show(m.scope.Kind)
}

// show switches to a scope and loads it.
func (m *Model) show(kind git.Kind) {
	scope := git.Scope{Kind: kind}
	switch kind {
	case git.Branch:
		if m.base == "" {
			m.base = m.Opts.BaseBranch
		}
		if m.base == "" {
			base, err := m.src.DefaultBase()
			if err != nil {
				m.scope = scope
				if errors.Is(err, git.ErrNoBase) {
					m.setNotice(noBaseMessage, false)
				} else {
					m.setNotice(err.Error(), true)
				}
				return
			}
			m.base = base
		}
		scope.Base = m.base
	case git.Commits:
		if m.from == "" {
			m.pickCommits()
			return
		}
		scope.From, scope.To = m.from, m.to
	}
	m.scope = scope
	m.load()
}

// load asks for the current scope's changes. The selected file stays
// selected, and the cursor in its diff stays on the same line, if they are
// still there.
func (m *Model) load() {
	selected, place := git.Change{}, positionOf(m.Line)
	if m.Cursor < len(m.Changes) {
		selected = m.Changes[m.Cursor]
	}
	changes, err := m.src.Changes(m.scope)
	switch {
	case errors.Is(err, git.ErrNoTurn):
		m.setNotice(noTurnMessage, false)
		return
	case err != nil:
		m.setNotice(err.Error(), true)
		return
	case len(changes) == 0:
		m.setNotice(m.emptyMessage(), false)
		return
	}
	changes = TreeOrder(changes)
	m.Changes, m.notice, m.failed = changes, "", false
	m.stagedPrint = ""
	if m.scope.Kind == git.Uncommitted {
		m.stagedPrint, _ = m.src.StagedPrint() // on an error the final question will find it changed
	}
	m.widest = 0
	for _, row := range TreeRows(changes, nil) {
		m.widest = max(m.widest, rowWidth(row))
	}
	m.previous, m.diffs = m.diffs, map[string]*fileDiff{}
	m.Cursor, m.top, m.listAnchor = 0, 0, noRow
	m.Line, m.anchor, m.restore = nil, nil, position{}
	// The same file, on the same side if it is still there, else on the other.
	found := -1
	for i, change := range changes {
		if change.Path == selected.Path && selected.Path != "" && (found < 0 || change.Staged == selected.Staged) {
			found = i
		}
	}
	if found >= 0 {
		m.Cursor, m.restore = found, place
		return
	}
	m.diffTop, m.scrollX = 0, 0
}

func (m *Model) setNotice(text string, failed bool) {
	m.Changes, m.Cursor, m.top, m.onRow, m.listAnchor = nil, 0, 0, noRow, noRow
	m.diffs = map[string]*fileDiff{}
	m.Line, m.anchor, m.restore = nil, nil, position{}
	m.diffTop, m.scrollX = 0, 0
	m.notice, m.failed = text, failed
}

// sync brings the diff in line with the rest of the state after an event:
// which file's diff is on screen, and where the cursor is in it.
func (m *Model) sync() {
	m.Shown = nil
	if m.Opts.Problem != "" || len(m.Changes) == 0 {
		m.Focus = FocusList
		return
	}
	m.settleList()
	if m.Picker != nil || m.help || (!m.sideBySide() && m.Focus != focusDiff) {
		return // the diff is not on screen, so it is not fetched
	}
	change := m.Changes[m.Cursor]
	// One path can be listed twice, deleted and untracked, so the status is
	// part of what identifies an entry.
	entry := diffKey(change)
	d := m.diffs[entry]
	if d == nil {
		d = loadDiff(m.src, m.scope, change, m.previous[entry])
		m.diffs[entry] = d
	}
	m.Shown = d
	if _, mine := d.hunkOf[m.Line]; !mine {
		m.Line, m.restore, m.reveal = d.lineAt(m.restore), position{}, true
	}
	if _, mine := d.hunkOf[m.anchor]; !mine {
		m.anchor = nil
	}
	codeWidth := m.diffWidth() - d.gutter()
	if m.split() {
		codeWidth = (m.diffWidth()-1)/2 - d.numWidth - 2
	}
	m.scrollX = max(0, min(m.scrollX, d.maxWidth-codeWidth))
}

// diffKey is what a loaded diff is kept under. One path can be listed twice,
// deleted and untracked, or staged and not staged, so the status and the
// side are part of what identifies an entry.
func diffKey(change git.Change) string {
	key := string(change.Status) + " " + change.Path
	if change.Staged {
		key = "staged " + key
	}
	return key
}

// CursorLine is the line the diff cursor is on, if a diff is shown.
func (m *Model) CursorLine() *diff.Line {
	if m.Shown == nil {
		return nil
	}
	return m.Line
}

func (m *Model) emptyMessage() string {
	switch m.scope.Kind {
	case git.Uncommitted:
		return "No uncommitted changes."
	case git.Branch:
		return "No changes since " + m.scope.Base + "."
	case git.LastTurn:
		message := "Nothing has changed since the last turn started"
		if turn, ok, err := m.src.LastTurn(); ok && err == nil {
			message += " at " + clock(turn.StartedAt)
		}
		return message + "."
	default:
		return "These commits changed no files."
	}
}

// clock formats a time for a person: the time alone when it is today.
func clock(t time.Time) string {
	t = t.Local()
	now := time.Now()
	if t.Year() == now.Year() && t.YearDay() == now.YearDay() {
		return t.Format("15:04")
	}
	return t.Format("Jan 2 15:04")
}

func (m *Model) pickBase() {
	branches, err := m.src.Branches()
	if err != nil {
		m.setNotice(err.Error(), true)
		return
	}
	items := make([]pickItem, len(branches))
	for i, branch := range branches {
		items[i] = pickItem{label: branch, value: branch}
	}
	m.Picker = &picker{
		title:    "Compare the branch with",
		items:    items,
		freeText: true,
		choose: func(values []string) {
			m.base = values[0]
			m.show(git.Branch)
		},
	}
}

func (m *Model) pickCommits() {
	commits, err := m.src.Log(commitLimit)
	if err != nil {
		m.setNotice(err.Error(), true)
		return
	}
	if len(commits) == 0 {
		m.scope = git.Scope{Kind: git.Commits}
		m.setNotice(noCommitsMessage, false)
		return
	}
	items := make([]pickItem, len(commits))
	short := map[string]string{}
	for i, commit := range commits {
		items[i] = pickItem{label: commit.Short + "  " + commit.Date + "  " + commit.Subject, value: commit.Hash}
		short[commit.Hash] = commit.Short
	}
	m.Picker = &picker{
		title:  "Pick a commit",
		items:  items,
		ranged: true,
		choose: func(values []string) {
			// The list is newest first, so a range arrives as newest, oldest.
			m.to, m.from = values[0], values[len(values)-1]
			m.commitLabel = short[m.from]
			if m.from != m.to {
				m.commitLabel += ".." + short[m.to]
			}
			m.show(git.Commits)
		},
	}
}

// maxMessageRows keeps a message from taking the screen over in a very narrow pane.
const maxMessageRows = 6

// message is what the footer has to say right now, if anything: a one-off
// notice. Key hints may be cut short; a message never is, because its end
// ("your comments are kept") is the part that matters. So it is wrapped and
// the footer grows to hold it. Questions are boxes in the middle; see modal.go.
func (m *Model) message() []string {
	text := m.flash
	if text == "" && m.committing {
		text = "Committing… your hooks are running, which can take a while."
	}
	if text == "" {
		return nil
	}
	rows := tty.Wrap(text, m.Width-2)
	return rows[:min(len(rows), maxMessageRows)]
}

// bodyHeight is the number of rows between the scope bar and the footer.
func (m *Model) bodyHeight() int { return max(0, m.height-3-max(1, len(m.message()))) }

// sideBySide reports whether the list and the diff are shown together.
func (m *Model) sideBySide() bool { return m.Width >= sideBySideMin && len(m.Changes) > 0 }

// listWidth is the width of the list beside the diff. It is 44 columns, and
// up to 60 when a name is longer than that, but never more than a third of
// the pane: the diff is what the pane is for.
func (m *Model) listWidth() int {
	return max(28, min(m.Width/3, max(44, min(60, m.widest))))
}

// diffWidth is the width of the area the diff is drawn in.
func (m *Model) diffWidth() int {
	if m.sideBySide() {
		return m.Width - m.listWidth() - 1
	}
	return m.Width
}

// split reports whether the diff shows old and new side by side. A file that
// was added or deleted whole never is, whatever view is chosen: one of the
// two halves would be empty.
func (m *Model) split() bool {
	if m.Shown != nil && m.Shown.oneSided {
		return false
	}
	switch m.viewMode {
	case viewUnified:
		return false
	case viewSplit:
		return m.diffWidth() >= splitFloor
	}
	return m.diffWidth() >= splitMin
}

// View returns exactly one line per terminal row.
func (m *Model) View() []tty.Line {
	if m.height <= 0 {
		return nil
	}
	lines := []tty.Line{m.header(), m.scopeBar(), {}}
	if rows := m.bodyHeight(); rows > 0 {
		lines = append(lines, m.body(rows)...)
	}
	footer := m.footer()
	footer = footer[:min(len(footer), m.height)]
	lines = clip(lines, m.height-len(footer))
	// A question or notice opens over the body, in the middle.
	if bottom := len(lines); bottom > 3 {
		lines = overlay(lines, m.modalBox(m.Width, bottom-3), 3, bottom, m.Width)
	}
	return append(lines, footer...)
}

func (m *Model) header() tty.Line {
	text := " review-me " + m.Opts.Version
	if m.src != nil {
		text += " · " + m.src.Name()
	}
	return tty.Line{Spans: []tty.Span{{Text: text + " ", Style: headerStyle}}, Fill: headerStyle}
}

func (m *Model) scopeBar() tty.Line {
	labels := []struct {
		kind git.Kind
		text string
	}{
		{git.Uncommitted, "u uncommitted"},
		{git.Branch, "b branch"},
		{git.LastTurn, "t last turn"},
		{git.Commits, "g commits"},
	}
	const gap = "   "
	texts := make([]string, len(labels))
	full := 1 + len(gap)*(len(labels)-1)
	for i, label := range labels {
		texts[i] = label.text
		switch {
		case label.kind == git.Branch && m.base != "":
			texts[i] += ":" + m.base
		case label.kind == git.Commits && m.commitLabel != "":
			texts[i] += ":" + m.commitLabel
		}
		full += tty.Width(texts[i])
	}
	// In a narrow pane the other scopes shrink to their key, so that the name
	// of the active one is never what gets cut off.
	compact := full > m.Width

	line := tty.Line{Spans: []tty.Span{{Text: " "}}}
	for i, label := range labels {
		active := label.kind == m.scope.Kind && m.Opts.Problem == ""
		text, style := texts[i], idleTab
		if active {
			style = activeTab
		} else if compact {
			text = label.text[:1]
		}
		if i > 0 {
			line.Spans = append(line.Spans, tty.Span{Text: gap})
		}
		line.Spans = append(line.Spans, tty.Span{Text: text, Style: style})
	}
	return line
}

func (m *Model) body(rows int) []tty.Line {
	// The commit message box sits under everything else, across the whole
	// width, wherever the keys were when it opened.
	if m.CommitBox && m.Editor != nil {
		height := m.Editor.height(rows - 1)
		box := m.commitBoxLines(height, m.Width)
		return append(clip(m.bodyContent(rows-len(box)), rows-len(box)), box...)
	}
	return m.bodyContent(rows)
}

func (m *Model) bodyContent(rows int) []tty.Line {
	switch {
	case m.Opts.Problem != "":
		return noticeLines(m.Opts.Problem, errorStyle, m.Width)
	case m.help:
		return helpLines(m.Width)
	case m.Picker != nil:
		return m.Picker.view(rows, m.Width)
	case m.notice != "" && m.failed:
		return noticeLines(m.notice, errorStyle, m.Width)
	case m.notice != "":
		return noticeLines(m.notice, noticeStyle, m.Width)
	case m.sideBySide():
		listWidth, diffWidth := m.listWidth(), m.diffWidth()
		list, shown := m.listLines(rows, listWidth), m.diffLines(rows, diffWidth)
		lines := make([]tty.Line, rows)
		for i := range lines {
			spans := lineAt(list, i).Fit(listWidth)
			spans = append(spans, tty.Span{Text: "│", Style: dividerStyle})
			lines[i] = tty.Line{Spans: append(spans, lineAt(shown, i).Fit(diffWidth)...)}
		}
		return lines
	case m.Focus == focusDiff:
		return m.diffLines(rows, m.Width)
	}
	return m.listLines(rows, m.Width)
}

func lineAt(lines []tty.Line, i int) tty.Line {
	if i < len(lines) {
		return lines[i]
	}
	return tty.Line{}
}

// noticeLines lays a message out for a pane of the given width. Messages are
// wrapped, never cut: the end of an error is usually the part that matters.
func noticeLines(text string, style tty.Style, width int) []tty.Line {
	var lines []tty.Line
	for _, paragraph := range strings.Split(text, "\n") {
		for _, row := range tty.Wrap(paragraph, width-2) {
			lines = append(lines, tty.Line{Spans: []tty.Span{{Text: " " + row, Style: style}}})
		}
	}
	return lines
}

// listLines draws the visible part of the file list, a tree of the folders
// the changed files are in.
func (m *Model) listLines(height, width int) []tty.Line {
	rows := m.ListRows()
	at := m.ListAt(rows)
	m.top = scrollTo(m.top, at, height)
	counts := m.unsentCounts()
	if len(rows) == 0 {
		return nil
	}
	from, to, staged := m.selectedRows(rows, at)
	var lines []tty.Line
	for i := m.top; i < len(rows) && i < m.top+height; i++ {
		picked := m.listAnchor != noRow && i >= from && i <= to && rows[i].Staged == staged
		lines = append(lines, m.treeLine(rows[i], i == at, picked, width, counts))
	}
	return lines
}

func pathLabel(change git.Change) string {
	if change.OldPath != "" {
		return change.OldPath + " → " + change.Path
	}
	return change.Path
}

// diffLines draws the diff area: the selected file's diff and, while a
// comment is being written, the editor below it.
func (m *Model) diffLines(rows, width int) []tty.Line {
	if m.Editor == nil || m.Shown == nil || m.CommitBox {
		return m.diffRows(rows, width)
	}
	// The editor sits directly under what is shown of the diff, so that in a
	// tall pane it is next to the lines it is about, not at the far bottom.
	height := m.Editor.height(rows - 1)
	return append(m.diffRows(rows-height, width), m.Editor.View(height, width)...)
}

// diffRows draws the selected file's diff: its name, then as many rows as fit.
func (m *Model) diffRows(rows, width int) []tty.Line {
	d := m.Shown
	if d == nil || rows <= 0 {
		return nil
	}
	title := titleStyle
	if m.Focus == focusDiff {
		title.Underline = true
	}
	// In a list of two sections the same path can stand for two diffs.
	part := ""
	if stagedCount(m.Changes) > 0 {
		part = " · not staged"
		if m.Changes[m.Cursor].Staged {
			part = " · staged"
		}
	}
	name := tty.TruncateLeft(pathLabel(m.Changes[m.Cursor]), width-2-tty.Width(part))
	lines := []tty.Line{{Spans: []tty.Span{{Text: " " + name, Style: title}, {Text: part, Style: noticeStyle}}}}
	if d.notice != "" {
		style := noticeStyle
		if d.failed {
			style = errorStyle
		}
		return append(lines, noticeLines(d.notice, style, width)...)
	}

	split := m.split()
	all := m.rows()
	visible := rows - 1
	from, to := m.selection(all)
	if at := rowIndex(all, m.Line); at >= 0 {
		// A line reached by a jump is drawn a quarter of the way down, not on
		// the bottom row, when it was off screen.
		if m.reveal && (at < m.diffTop || at >= m.diffTop+visible) {
			m.diffTop = max(0, at-visible/4)
		}
		m.reveal = false
		m.diffTop = scrollTo(m.diffTop, at, visible)
		// Keep a hunk's header on screen with its first line.
		if m.diffTop == at && at > 0 && all[at-1].kind == rowHunk && visible > 1 {
			m.diffTop--
		}
		// And the comments under the cursor's line on screen with it, as far
		// as they fit without pushing that line off the top.
		end := at
		for end+1 < len(all) && all[end+1].kind == rowComment {
			end++
		}
		if end >= m.diffTop+visible {
			m.diffTop = min(at, end-visible+1)
		}
	}
	m.diffTop = max(0, min(m.diffTop, len(all)-1))
	for i := m.diffTop; i < len(all) && i < m.diffTop+visible; i++ {
		row := all[i]
		switch row.kind {
		case rowNote:
			lines = append(lines, tty.Line{Spans: []tty.Span{{Text: " " + row.text, Style: noticeStyle}}})
		case rowHunk:
			lines = append(lines, tty.Line{Spans: []tty.Span{{Text: row.text, Style: hunkStyle}}})
		case rowComment:
			lines = append(lines, tty.Line{Spans: []tty.Span{{Text: " " + row.text, Style: row.style}}, Fill: row.style})
		case rowLine:
			// The cursor's row and every row of a selection are highlighted.
			marked := m.Focus == focusDiff && i >= from && i <= to
			if split {
				lines = append(lines, d.splitRow(row, marked, m.scrollX, width))
			} else {
				lines = append(lines, d.unifiedRow(row, marked, m.scrollX, width))
			}
		}
	}
	return lines
}

// footer is the bottom of the screen: a message or question when there is
// one, otherwise one row of key hints and the position in the list.
func (m *Model) footer() []tty.Line {
	if message := m.message(); message != nil {
		lines := make([]tty.Line, len(message))
		for i, row := range message {
			lines[i] = tty.Line{Spans: []tty.Span{{Text: " " + row, Style: flashStyle}}}
		}
		return lines
	}
	return []tty.Line{m.hints()}
}

func (m *Model) hints() tty.Line {
	left, right := " j/k move  enter open  ←/→ fold  u b t g scope  l comments  s send  r refresh  ? keys  q quit", ""
	if m.scope.Kind == git.Uncommitted {
		left = " j/k move  enter open  ←/→ fold  space stage  v select  C commit  u b t g scope  l comments  s send  r refresh  ? keys  q quit"
	}
	switch {
	case m.Editor != nil:
		return tty.Line{Spans: []tty.Span{{Text: " enter save  alt+enter new line  esc cancel", Style: footerStyle}}}
	case m.help:
		return tty.Line{Spans: []tty.Span{{Text: " any key closes this", Style: footerStyle}}}
	case m.Opts.Problem != "":
		left = " q quit"
	case m.Picker != nil:
		// The most needed keys come first; a narrow pane cuts the end.
		left = " enter choose  esc cancel  ↑/↓ move  type to filter"
		if m.Picker.ranged {
			left = " enter choose  tab mark range  esc cancel  ↑/↓ move  type to filter"
		}
	case m.Focus == focusDiff:
		left = " j/k line  c comment  v select  e edit  d delete  s send  ] [ change  f F file  esc list  ? keys"
	}
	if m.Picker == nil && m.Opts.Problem == "" && len(m.Changes) > 0 {
		noun := "files"
		if len(m.Changes) == 1 {
			noun = "file"
		}
		right = fmt.Sprintf("%d/%d %s ", m.Cursor+1, len(m.Changes), noun)
	}
	if right == "" {
		return tty.Line{Spans: []tty.Span{{Text: left, Style: footerStyle}}}
	}
	// The position in the list is kept; the key hints give way to it.
	left = tty.Truncate(left, m.Width-tty.Width(right)-1)
	gap := max(1, m.Width-tty.Width(left)-tty.Width(right))
	return tty.Line{Spans: []tty.Span{{Text: left + strings.Repeat(" ", gap) + right, Style: footerStyle}}}
}
