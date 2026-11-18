package uitest

import (
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// Space is the key that stages and unstages. Written as a word it would be
// pressed letter by letter.
const Space = " "

// StagingSource is a repository with four uncommitted changes, none staged.
func StagingSource() *FakeSource {
	src := NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'M', Path: "app/model.go"},
		{Status: 'M', Path: "app/view.go"},
		{Status: '?', Path: "docs/notes.md"},
		{Status: 'M', Path: "main.go"},
	}
	for _, change := range src.ChangeLists[git.Uncommitted] {
		src.Patches[change.Path] = "@@ -1,1 +1,1 @@\n-old line\n+new line of " + change.Path + "\n"
	}
	return src
}

// CursorRow describes the row the list cursor is on: "staged " or "" first,
// then a heading's text, a folder's path with a slash, or a file's path.
func CursorRow(m *ui.Model) string {
	rows := m.ListRows()
	row := rows[m.ListAt(rows)]
	side := ""
	if row.Staged {
		side = "staged "
	}
	switch {
	case row.Heading:
		return row.Label
	case row.Dir != "":
		return side + row.Dir + "/"
	}
	return side + m.Changes[row.File].Path
}

// GoToRow moves the list cursor to the row cursorRow describes as want.
func GoToRow(t *testing.T, m *ui.Model, want string) {
	t.Helper()
	Press(m, "home")
	for range len(m.ListRows()) {
		if CursorRow(m) == want {
			return
		}
		Press(m, "j")
	}
	t.Fatalf("no row %q in the list:\n%s", want, strings.Join(Drawn(m, m.Width), "\n"))
}

func WantCalls(t *testing.T, what string, got [][]string, want ...[]string) {
	t.Helper()
	if len(got) == 0 && len(want) == 0 {
		return
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s calls = %q, want %q", what, got, want)
	}
}
