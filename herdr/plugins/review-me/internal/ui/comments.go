package ui

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// confirmation is a question, drawn as a box in the middle of the screen,
// that only "y" answers with yes. A question can also take "n" as an answer
// of its own; any other key cancels.
type confirmation struct {
	title     string   // in the box's top border
	warnings  []string // shown first, in the warning colour
	Question  string   // the question itself
	lines     []string // shown under the question, as they are, such as a message
	itemsHead string   // a heading for items listed under the question
	items     []string // listed one per line, such as the hooks a commit runs
	keys      string   // what each key does: "y commits · any other key cancels"
	yes       func()
	no        func() // nil: "n" cancels like any other key
	otherKey  string // one more key with a meaning of its own, if any
	other     func() // run on otherKey
	cancel    func() // run on any other key; nil: nothing
}

const helpText = `Moving
  j k, arrows      move in the list or the diff
  PageUp PageDown  a page at a time
  Home End         first and last
  Tab              switch between the list and the diff
  Enter            open the selected file's diff; fold or unfold a folder
  Space            in the list: stage, or unstage what is staged (file, folder, section)
  left right       in the list: fold a folder or go up to it, unfold or go in
  Esc              drop a selection; back to the list
  ] [              next and previous change
  f F              next and previous file
  left right       in the diff: scroll long lines sideways
  |                diff view: auto, unified, split

Scopes
  u b t g          uncommitted, branch, last turn, commits
  B                pick the base branch
  G                pick a commit or a range
  r                refresh

Letters in the list
  A new   M modified   D deleted   R renamed   C copied
  T type changed   U merge conflict

Comments
  v                select a range of lines; in the list, several files
  c                comment on the line or the selection
  e d              edit or delete the comment under the cursor
  n N              next and previous comment
  l                list all comments
  s                send the unsent comments to the agent
  C                commit what is staged; the program you pick can suggest the message
  x                clear the comments already sent

  ?                this help
  q, Ctrl+C        quit`

// rows is the shown diff laid out for the current view, comments included.
func (m *Model) rows() []viewRow {
	return m.Shown.rows(m.split(), m.diffWidth(), m.comments.For(m.Shown.path))
}

// selection returns the first and last row of the selection, which is the
// cursor's own row when nothing is selected.
func (m *Model) selection(rows []viewRow) (from, to int) {
	at := rowIndex(rows, m.Line)
	from, to = at, at
	if anchor := rowIndex(rows, m.anchor); anchor >= 0 && at >= 0 {
		from, to = min(anchor, at), max(anchor, at)
	}
	return from, to
}

// selectedLines returns the lines of the selection in reading order. ok is
// false when the selection reaches into another hunk.
func (m *Model) selectedLines() (lines []*diff.Line, ok bool) {
	rows := m.rows()
	from, to := m.selection(rows)
	if from < 0 {
		return nil, true
	}
	hunk := rows[from].hunk
	for _, row := range rows[from : to+1] {
		if row.kind != rowLine {
			continue
		}
		if row.hunk != hunk {
			return nil, false
		}
		if row.left != nil {
			lines = append(lines, row.left)
		}
		if row.right != nil && row.right != row.left {
			lines = append(lines, row.right)
		}
	}
	return lines, true
}

// startComment opens the editor for a comment on the cursor line or the selection.
func (m *Model) startComment() {
	if m.Shown == nil || m.Line == nil {
		return
	}
	lines, ok := m.selectedLines()
	if !ok {
		m.flash = "A comment must stay inside one hunk."
		return
	}
	if len(lines) == 0 {
		return
	}
	// The comment is numbered by the new version's lines wherever the
	// selection has any; a selection of only removed lines uses the old ones.
	c := review.Comment{Path: m.Shown.path, Side: review.Old}
	for _, line := range lines {
		c.Snippet = append(c.Snippet, signed(line))
		if line.Kind != diff.Removed {
			c.Side = review.New
		}
	}
	for _, line := range lines {
		n := line.Old
		if c.Side == review.New {
			if line.Kind == diff.Removed {
				continue
			}
			n = line.New
		}
		if c.Start == 0 || n < c.Start {
			c.Start = n
		}
		c.End = max(c.End, n)
	}
	m.Editor = NewEditor("Comment on "+c.Path+", "+lineLabel(c), "", func(text string) {
		c.Text = text
		saved, err := m.comments.Add(c)
		if err != nil {
			m.flash = "The comment was not saved to disk: " + err.Error()
		}
		m.current, m.anchor = saved.ID, nil
	})
}

// CommentAtCursor returns a comment whose range includes the cursor's row.
// When several do, the one last written or gone to is preferred.
func (m *Model) CommentAtCursor() (review.Comment, bool) {
	if m.Shown == nil || m.Line == nil {
		return review.Comment{}, false
	}
	rows := m.rows()
	at := rowIndex(rows, m.Line)
	if at < 0 {
		return review.Comment{}, false
	}
	var found *review.Comment
	for _, c := range m.comments.For(m.Shown.path) {
		if covers(c, rows[at].left) || covers(c, rows[at].right) {
			if c.ID == m.current {
				return c, true
			}
			if found == nil {
				found = &c
			}
		}
	}
	if found == nil {
		return review.Comment{}, false
	}
	return *found, true
}

func (m *Model) editComment() {
	c, ok := m.CommentAtCursor()
	if !ok {
		return
	}
	m.Editor = NewEditor("Edit the comment on "+c.Path+", "+lineLabel(c), c.Text, func(text string) {
		if err := m.comments.Update(c.ID, text); err != nil {
			m.flash = "The comment was not saved to disk: " + err.Error()
		}
	})
}

func (m *Model) deleteComment() {
	c, ok := m.CommentAtCursor()
	if !ok {
		return
	}
	m.Confirm = &confirmation{
		title:    "Delete comment",
		Question: "Delete this comment?",
		keys:     "y deletes · any other key keeps it",
		yes: func() {
			if err := m.comments.Delete(c.ID); err != nil {
				m.flash = "The deletion was not saved to disk: " + err.Error()
			}
		},
	}
}

// commentPlace is the lines of a comment as shown in lists: "12" or "12-14".
func commentPlace(c review.Comment) string {
	if c.Start == c.End {
		return strconv.Itoa(c.Start)
	}
	return fmt.Sprintf("%d-%d", c.Start, c.End)
}

// listComments opens a list of every comment; choosing one goes to it.
func (m *Model) listComments() {
	all := m.comments.All()
	if len(all) == 0 {
		m.flash = "No comments yet. Press c on a line of a diff to write one."
		return
	}
	items := make([]pickItem, len(all))
	for i, c := range all {
		first, _, _ := strings.Cut(c.Text, "\n")
		label := c.Path + ":" + commentPlace(c) + "  " + first
		if c.Sent {
			label += "  (sent)"
		}
		items[i] = pickItem{label: label, value: strconv.Itoa(c.ID)}
	}
	m.Picker = &picker{
		title: "Comments",
		items: items,
		choose: func(values []string) {
			for _, c := range all {
				if strconv.Itoa(c.ID) == values[0] {
					m.goTo(c)
				}
			}
		},
	}
}

// goTo shows the file a comment is on, with the cursor on the last line of
// its range, which is the line the comment is drawn under.
func (m *Model) goTo(c review.Comment) {
	for i, change := range m.Changes {
		if change.Path != c.Path {
			continue
		}
		m.selectFile(i)
		m.Line, m.anchor = nil, nil
		m.restore = position{new: c.End}
		if c.Side == review.Old {
			m.restore = position{old: c.End}
		}
		m.current, m.Focus = c.ID, focusDiff
		return
	}
	m.flash = c.Path + " is not among the changes of this scope."
}

// stepComment goes to the next or previous comment, wrapping around at the
// ends. The order is the list's, top to bottom, and within a file by line.
func (m *Model) stepComment(direction int) {
	every := m.comments.All()
	if len(every) == 0 {
		m.flash = "No comments yet. Press c on a line of a diff to write one."
		return
	}
	// Only comments on files of this scope can be gone to. One on a file
	// outside it must not be a wall the others are stuck behind.
	place := map[string]int{} // where each file is in the list
	for i, change := range m.Changes {
		if _, seen := place[change.Path]; !seen {
			place[change.Path] = i
		}
	}
	var all []review.Comment
	for _, c := range every {
		if _, listed := place[c.Path]; listed {
			all = append(all, c)
		}
	}
	// The store hands them over by path and line; the list has its folders
	// first, so the files are put in its order. Lines stay in theirs.
	sort.SliceStable(all, func(i, j int) bool { return place[all[i].Path] < place[all[j].Path] })
	if len(all) == 0 {
		m.flash = "None of the comments is on a file of this scope. Press l to list them."
		return
	}
	// From a comment the cursor is still on, step to its neighbour in the
	// list. This is what reaches every comment when several share a line.
	if at, ok := m.CommentAtCursor(); ok && at.ID == m.current && m.Focus == focusDiff {
		for i, c := range all {
			if c.ID == at.ID {
				m.goTo(all[(i+direction+len(all))%len(all)])
				return
			}
		}
	}
	// Otherwise go by position: the first comment after the cursor, or the
	// last one before it.
	file, line := place[m.Changes[m.Cursor].Path], 0
	if current := m.CursorLine(); current != nil && m.Focus == focusDiff {
		if line = current.New; current.Kind == diff.Removed {
			line = current.Old
		}
	}
	after := func(c review.Comment) bool {
		return place[c.Path] > file || (place[c.Path] == file && c.Start > line)
	}
	before := func(c review.Comment) bool {
		return place[c.Path] < file || (place[c.Path] == file && c.Start < line)
	}

	target := all[0]
	if direction > 0 {
		for _, c := range all {
			if after(c) {
				target = c
				break
			}
		}
	} else {
		target = all[len(all)-1]
		for i := len(all) - 1; i >= 0; i-- {
			if before(all[i]) {
				target = all[i]
				break
			}
		}
	}
	m.goTo(target)
}

// unsentCounts is the number of unsent comments on each file.
func (m *Model) unsentCounts() map[string]int {
	counts := map[string]int{}
	for _, c := range m.comments.Unsent() {
		counts[c.Path]++
	}
	return counts
}

func helpLines(width int) []tty.Line {
	var lines []tty.Line
	for _, row := range strings.Split(helpText, "\n") {
		style := tty.Style{}
		if row != "" && !strings.HasPrefix(row, " ") {
			style = titleStyle // a section heading
		}
		lines = append(lines, tty.Line{Spans: []tty.Span{{Text: " " + row, Style: style}}})
	}
	return lines
}
