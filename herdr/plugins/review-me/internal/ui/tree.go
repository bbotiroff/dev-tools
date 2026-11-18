package ui

import (
	"fmt"
	"sort"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// TreeRow is one row of the file list: a folder, a changed file, or the
// heading of a section.
type TreeRow struct {
	key     RowID  // tells the row from every other row of the list
	Dir     string // a folder's path, without a slash at the end; "" otherwise
	Label   string // the folder's name, the file's, or the heading's text
	Depth   int
	File    int  // the file's place in the changes; -1 for a folder or heading
	Staged  bool // the row is in the section of staged changes
	Heading bool // the row is a section's heading
}

// RowID identifies a row: what kind of row it is, which section it is in,
// and its path. It is a value of its own and not a text built from those,
// because a path can hold any byte but NUL: whatever marks a text key was
// built with, some folder could be named exactly like another row's key.
// The same folder can be in both sections, folded in one and open in the
// other, so the section is part of it.
type RowID struct {
	kind   byte // 'f' a file, 'd' a folder, 'h' a heading
	staged bool
	path   string
}

// noRow is the identity of no row at all.
var noRow RowID

func FolderKey(staged bool, dir string) RowID { return RowID{kind: 'd', staged: staged, path: dir} }

func fileKey(change git.Change) RowID {
	return RowID{kind: 'f', staged: change.Staged, path: change.Path}
}

func headingKey(staged bool) RowID { return RowID{kind: 'h', staged: staged} }

// entry is a change's path as the tree reads it. git lists a repository
// nested in this one as a path ending in a slash; it is an entry like any
// file, so the slash is not a level of its own.
func entry(change git.Change) string { return strings.TrimSuffix(change.Path, "/") }

// TreeOrder returns the changes in the order the list shows them: what is
// staged first, and in each of the two parts, in every folder its folders
// first, then its files, each by name. Everything in one folder ends up next
// to each other, which treeRows relies on.
func TreeOrder(changes []git.Change) []git.Change {
	sorted := append([]git.Change(nil), changes...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Staged != sorted[j].Staged {
			return sorted[i].Staged
		}
		a, b := entry(sorted[i]), entry(sorted[j])
		for {
			inA, inB := strings.IndexByte(a, '/'), strings.IndexByte(b, '/')
			switch {
			case inA < 0 && inB < 0:
				return a < b
			case inA < 0 || inB < 0:
				return inB < 0 // the one that is in a folder comes first
			case a[:inA] != b[:inB]:
				return a[:inA] < b[:inB]
			}
			a, b = a[inA+1:], b[inB+1:]
		}
	})
	return sorted
}

// stagedCount is the number of staged changes, which treeOrder puts first.
func stagedCount(changes []git.Change) int {
	n := 0
	for n < len(changes) && changes[n].Staged {
		n++
	}
	return n
}

// TreeRows lays changes, in tree order, out as the rows of a tree. What is
// inside a folded folder is left out. A folder that holds nothing but one
// other folder shares a row with it, "docs/guide", as editors do.
//
// When something is staged the list is in two sections, each a tree of its
// own under a heading: what is staged, then the changes that are not. With
// nothing staged there is one tree and no heading.
func TreeRows(changes []git.Change, folded map[RowID]bool) []TreeRow {
	staged := stagedCount(changes)
	if staged == 0 {
		return appendTree(nil, changes, 0, len(changes), "", 0, folded)
	}
	rows := []TreeRow{{key: headingKey(true), Label: fmt.Sprintf("Staged (%d)", staged), File: -1, Staged: true, Heading: true}}
	rows = appendTree(rows, changes, 0, staged, "", 0, folded)
	if staged < len(changes) {
		rows = append(rows, TreeRow{key: headingKey(false), Label: fmt.Sprintf("Changes (%d)", len(changes)-staged), File: -1, Heading: true})
		rows = appendTree(rows, changes, staged, len(changes), "", 0, folded)
	}
	return rows
}

// appendTree adds the rows for changes[from:to], all of which are in one
// section and inside the folder prefix ("" or a path ending in a slash).
func appendTree(rows []TreeRow, changes []git.Change, from, to int, prefix string, depth int, folded map[RowID]bool) []TreeRow {
	staged := from < to && changes[from].Staged
	for i := from; i < to; {
		rest := entry(changes[i])[len(prefix):]
		slash := strings.IndexByte(rest, '/')
		if slash < 0 {
			rows = append(rows, TreeRow{key: fileKey(changes[i]), Label: fileLabel(changes[i]), Depth: depth, File: i, Staged: staged})
			i++
			continue
		}
		// A folder: everything that follows and is inside it belongs to it.
		dir := prefix + rest[:slash+1]
		inside := func(k int, dir string) bool { return strings.HasPrefix(entry(changes[k]), dir) }
		end := i
		for end < to && inside(end, dir) {
			end++
		}
		// While all of it is inside one subfolder, that subfolder joins the row.
		for {
			next := entry(changes[i])[len(dir):]
			slash := strings.IndexByte(next, '/')
			if slash < 0 || !inside(end-1, dir+next[:slash+1]) {
				break // sorted, so if the first and the last are inside, all are
			}
			dir += next[:slash+1]
		}
		path := strings.TrimSuffix(dir, "/")
		key := FolderKey(staged, path)
		rows = append(rows, TreeRow{key: key, Dir: path, Label: path[len(prefix):], Depth: depth, File: -1, Staged: staged})
		if !folded[key] {
			rows = appendTree(rows, changes, i, end, dir, depth+1, folded)
		}
		i = end
	}
	return rows
}

func baseName(path string) string { return path[strings.LastIndexByte(path, '/')+1:] }

// fileLabel is a file's name in the tree. A renamed file is listed under its
// new name, with where it came from: the old name alone when it stayed in
// its folder, the old path when it moved.
func fileLabel(change git.Change) string {
	path := entry(change)
	name := baseName(path) + change.Path[len(path):] // with the slash of a nested repository
	if change.OldPath == "" {
		return name
	}
	old := change.OldPath
	if strings.TrimSuffix(old, baseName(old)) == strings.TrimSuffix(path, baseName(path)) {
		old = baseName(old)
	}
	return old + " → " + name
}

// rowWidth is the number of columns a row needs to be drawn whole: its
// indentation, its arrow or status, its name, and a column to spare.
func rowWidth(row TreeRow) int {
	head := 3 // a file's status and the gap after it
	switch {
	case row.Heading:
		head = 0
	case row.Dir != "":
		head = 2 // a folder's arrow
	}
	return 1 + 2*row.Depth + head + tty.Width(row.Label) + 1
}

// ListRows is the file list as it is drawn: the tree, folded folders shut.
func (m *Model) ListRows() []TreeRow { return TreeRows(m.Changes, m.Folded) }

// ListAt is the row the list cursor is on: the folder or heading it was
// moved to, or else the selected file.
func (m *Model) ListAt(rows []TreeRow) int {
	for i, row := range rows {
		if (m.onRow != noRow && row.key == m.onRow) || (m.onRow == noRow && row.File == m.Cursor) {
			return i
		}
	}
	return 0
}

// moveTo puts the list cursor on a row. On a file's row that file becomes
// the selected one; on a folder's or a heading's row the selected file, and
// its diff, stay.
func (m *Model) moveTo(rows []TreeRow, i int) {
	row := rows[max(0, min(len(rows)-1, i))]
	if row.File < 0 {
		m.onRow = row.key
		return
	}
	m.selectFile(row.File)
}

// fold shuts or opens the folder with the given key.
func (m *Model) fold(key RowID, shut bool) {
	if shut {
		m.Folded[key] = true
	} else {
		delete(m.Folded, key)
	}
}

// settleList keeps the list cursor on a row that is there to be seen. A
// folder or heading holds it only while the list has the keys and the row
// still exists; otherwise it is on the selected file, whose folders are
// unfolded. A selection whose first row is gone is dropped.
func (m *Model) settleList() {
	if m.onRow != noRow || m.listAnchor != noRow {
		onRow, anchor := false, false
		for _, row := range m.ListRows() {
			onRow = onRow || row.key == m.onRow
			anchor = anchor || row.key == m.listAnchor
		}
		if !onRow || m.Focus == focusDiff {
			m.onRow = noRow
		}
		if !anchor || m.Focus == focusDiff {
			m.listAnchor = noRow
		}
	}
	if m.onRow == noRow && m.Cursor < len(m.Changes) {
		change := m.Changes[m.Cursor]
		path := entry(change)
		for i := range path {
			if path[i] == '/' {
				delete(m.Folded, FolderKey(change.Staged, path[:i]))
			}
		}
	}
}

// selectedRows returns the first and last row of the list selection, and
// the section it belongs to: the one it was begun in. Rows of the other
// section that lie in between are not part of it. With nothing selected it
// is the cursor's row alone.
func (m *Model) selectedRows(rows []TreeRow, at int) (from, to int, staged bool) {
	if m.listAnchor != noRow {
		for i, row := range rows {
			if row.key == m.listAnchor {
				return min(i, at), max(i, at), row.Staged
			}
		}
	}
	return at, at, rows[at].Staged
}

// treeLine draws one row of the list. A file shows its status and, after its
// name, the number of unsent comments on it. A folded folder shows the
// number of unsent comments on everything in it, so folding hides none.
func (m *Model) treeLine(row TreeRow, current, picked bool, width int, counts map[string]int) tty.Line {
	if row.Heading {
		style := sectionStyle
		switch {
		case current && m.Focus == FocusList:
			return tty.Line{Spans: []tty.Span{{Text: " " + row.Label, Style: cursorStyle}}, Fill: cursorStyle}
		case picked:
			style.BG = BgCursor
		}
		return tty.Line{Spans: []tty.Span{{Text: " " + row.Label, Style: style}}, Fill: tty.Style{BG: style.BG}}
	}
	head, headStyle, nameStyle := "", folderStyle, folderStyle
	unsent := 0
	if row.Dir != "" {
		head = "▾ "
		if m.Folded[row.key] {
			head = "▸ "
			for path, n := range counts {
				if strings.HasPrefix(path, row.Dir+"/") {
					unsent += n
				}
			}
		}
	} else {
		change := m.Changes[row.File]
		head, headStyle, nameStyle = statusLetter(change.Status)+"  ", StatusStyle(change.Status), tty.Style{}
		unsent = counts[change.Path]
	}
	head = " " + strings.Repeat("  ", row.Depth) + head
	badge := ""
	if unsent > 0 {
		badge = fmt.Sprintf("  (%d)", unsent)
	}
	room := width - tty.Width(head) - len(badge) - 1
	name := tty.Truncate(row.Label, room)
	if row.Dir != "" {
		name = tty.TruncateLeft(row.Label, room) // joined folders keep the last one
	}

	shown := row.Dir == "" && row.File == m.Cursor
	switch {
	case current && m.Focus == FocusList:
		return tty.Line{Spans: []tty.Span{{Text: head + name + badge, Style: cursorStyle}}, Fill: cursorStyle}
	case shown:
		// The file whose diff is on screen, while the keys are in the diff or
		// the list cursor is on a folder.
		style := restingStyle
		if picked {
			style.BG = BgCursor
		}
		return tty.Line{Spans: []tty.Span{{Text: head + name + badge, Style: style}}, Fill: tty.Style{BG: style.BG}}
	}
	line := tty.Line{Spans: []tty.Span{
		{Text: head, Style: headStyle},
		{Text: name, Style: nameStyle},
		{Text: badge, Style: badgeStyle},
	}}
	if picked { // a row of the selection
		for i := range line.Spans {
			line.Spans[i].Style.BG = BgCursor
		}
		line.Fill = tty.Style{BG: BgCursor}
	}
	return line
}
