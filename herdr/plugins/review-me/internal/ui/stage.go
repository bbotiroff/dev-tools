package ui

import (
	"bytes"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// Staging from the list. This is the one thing in the pane that writes to
// the repository, and what it writes is git's index. It happens on the space
// key and on nothing else: stageKey is called from one place, the list's key
// handling, and reaches the repository only through apply.

// stageKey is what space does in the list. Among the changes that are not
// staged it stages; among the staged ones it unstages. It acts on the row
// the cursor is on, a file, every file of a folder or of a whole section, or
// on the files of every selected row.
func (m *Model) stageKey(rows []TreeRow, at int) {
	if m.scope.Kind != git.Uncommitted {
		m.flash = "Staging works in the uncommitted scope. Press u to go there."
		return
	}
	files := m.filesOf(rows, at)
	if len(files) == 0 {
		return
	}
	// The list is read when the pane gets the focus, and the diffs when they
	// are shown; an agent may have changed the files since. So they are
	// looked at again now, and if they are not as shown, nothing is done
	// except showing them as they are.
	switch moved, err := m.movedOn(files); {
	case err != nil:
		m.flash = "Nothing was staged or unstaged: " + err.Error()
		return
	case moved:
		m.load()
		m.flash = "These files changed since they were last read, so nothing was staged or unstaged. They are shown as they are now; press Space again if that is still what you want."
		return
	}
	unstage := m.Changes[files[0]].Staged

	// A file with some changes staged and some not is in both sections.
	// Staging it replaces what was staged of it, and unstaging discards that;
	// the other key does not bring it back. So this asks first.
	other := map[string]bool{}
	for _, change := range m.Changes {
		if change.Staged != unstage {
			other[change.Path] = true
		}
	}
	var both []string
	for _, i := range files {
		if other[m.Changes[i].Path] {
			both = append(both, m.Changes[i].Path)
		}
	}
	if len(both) == 0 {
		m.apply(files, unstage)
		return
	}
	what := both[0]
	if len(both) > 1 {
		what = fmt.Sprintf("%s and %d more", both[0], len(both)-1)
	}
	q := &confirmation{
		title:    "Stage",
		Question: what + " has changes staged and changes not staged. Staging replaces what is staged of it.",
		keys:     "y stages · any other key cancels",
		yes:      func() { m.apply(files, unstage) },
	}
	if unstage {
		q.title = "Unstage"
		q.Question = what + " has changes staged and changes not staged. Unstaging discards what is staged of it; the file itself is not touched."
		q.keys = "y unstages · any other key cancels"
	}
	m.Confirm = q
}

// filesOf returns the files space acts on, as places in the changes: those
// of the selected rows, or of the cursor's row. All are in one section. A
// selection that reaches into the other section leaves the rows there out,
// since one key press either stages or unstages.
func (m *Model) filesOf(rows []TreeRow, at int) []int {
	from, to, staged := m.selectedRows(rows, at)
	seen := map[int]bool{}
	var files []int
	add := func(i int) {
		if !seen[i] {
			seen[i] = true
			files = append(files, i)
		}
	}
	for _, row := range rows[from : to+1] {
		switch {
		case row.Staged != staged:
		case row.Heading && from != to:
			// In a selection a heading is only a row that was passed over.
		case row.Heading:
			for i, change := range m.Changes {
				if change.Staged == row.Staged {
					add(i)
				}
			}
		case row.Dir != "" && from != to && !m.Folded[row.key]:
			// In a selection an open folder's files have rows of their own,
			// highlighted or not. Only a folded folder stands for its files.
		case row.Dir != "":
			for i, change := range m.Changes {
				if change.Staged == row.Staged && strings.HasPrefix(entry(change), row.Dir+"/") {
					add(i)
				}
			}
		default:
			add(row.File)
		}
	}
	return files
}

// movedOn reports whether the files are no longer what the pane shows:
// whether any of them is listed differently now, or has a different diff
// than the one that has been on screen.
func (m *Model) movedOn(files []int) (bool, error) {
	fresh, err := m.src.Changes(m.scope)
	if err != nil {
		return false, err
	}
	named := map[string]bool{}
	for _, i := range files {
		named[m.Changes[i].Path] = true
	}
	listed := func(changes []git.Change) []string {
		var entries []string
		for _, change := range changes {
			if named[change.Path] {
				entries = append(entries, diffKey(change)+" "+change.OldPath)
			}
		}
		sort.Strings(entries)
		return entries
	}
	if !slices.Equal(listed(m.Changes), listed(fresh)) {
		return true, nil
	}
	for _, i := range files {
		shown := m.diffs[diffKey(m.Changes[i])]
		if shown == nil || shown.failed || shown.patch == nil {
			continue // its diff was never on screen
		}
		patch, err := m.src.Diff(m.scope, m.Changes[i])
		if err != nil || !bytes.Equal(patch, shown.patch) {
			return true, nil
		}
	}
	return false, nil
}

// apply stages or unstages the files, reloads the list and says what was
// done. Whatever goes wrong, nothing is tried again.
func (m *Model) apply(files []int, unstage bool) {
	var paths []string
	for _, i := range files {
		paths = append(paths, m.Changes[i].Path)
		// A staged rename is two entries in the index: the new name, and the
		// removal of the old one. Unstaging takes both back.
		if old := m.Changes[i].OldPath; unstage && old != "" {
			paths = append(paths, old)
		}
	}
	// Where the first of them is among the files of its section: after the
	// list is reloaded the cursor goes to whatever is there then, the next
	// file, so that space can be pressed again.
	ordinal := 0
	for i := 0; i < files[0]; i++ {
		if m.Changes[i].Staged == unstage {
			ordinal++
		}
	}

	var refused []git.Refusal
	var err error
	done, not := "Staged", "Not staged"
	if unstage {
		done, not = "Unstaged", "Not unstaged"
		refused, err = m.src.Unstage(paths)
	} else {
		refused, err = m.src.Stage(paths)
	}
	if err != nil {
		// What state that left the files in is not assumed: they are read again.
		m.load()
		m.flash = not + ": " + err.Error()
		return
	}
	m.listAnchor = noRow
	m.load()
	m.settle(unstage, ordinal)

	var message []string
	if n := len(paths) - len(refused); n > 1 || (n == 1 && len(refused) > 0) {
		noun := "files"
		if n == 1 {
			noun = "file"
		}
		message = append(message, fmt.Sprintf("%s %d %s.", done, n, noun))
	}
	if len(refused) > 0 {
		text := not + ": " + refused[0].Path + " " + refused[0].Reason + "."
		if len(refused) > 1 {
			text += fmt.Sprintf(" And %d more.", len(refused)-1)
		}
		message = append(message, text)
	}
	m.flash = strings.Join(message, " ")
}

// settle puts the list cursor on the file that is now at a place among the
// staged or the unstaged files, or on the last of them, or, when that side
// is empty, on the first file there is.
func (m *Model) settle(staged bool, ordinal int) {
	last := -1
	for i, change := range m.Changes {
		if change.Staged != staged {
			continue
		}
		if last = i; ordinal == 0 {
			break
		}
		ordinal--
	}
	if last < 0 {
		last = 0
	}
	m.onRow = noRow
	if last < len(m.Changes) && last != m.Cursor {
		m.Cursor = last
		m.Line, m.anchor, m.restore = nil, nil, position{}
		m.diffTop, m.scrollX = 0, 0
	}
}
