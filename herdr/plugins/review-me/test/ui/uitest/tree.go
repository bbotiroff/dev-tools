package uitest

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

func Changed(paths ...string) []git.Change {
	changes := make([]git.Change, len(paths))
	for i, path := range paths {
		changes[i] = git.Change{Status: 'M', Path: path}
	}
	return changes
}

// NestedSource is a repository whose uncommitted changes sit in folders.
func NestedSource() *FakeSource {
	src := NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'M', Path: "README.md"},
		{Status: 'M', Path: "cmd/tool/main.go"},
		{Status: 'A', Path: "internal/app/pane.go"},
		{Status: 'M', Path: "internal/app/send.go"},
		{Status: '?', Path: "internal/ui/tree.go"},
	}
	for _, change := range src.ChangeLists[git.Uncommitted] {
		src.Patches[change.Path] = "@@ -1,2 +1,2 @@\n context\n-old line of " + change.Path + "\n+new line of " + change.Path + "\n"
	}
	return src
}

// ListCursor names the row the list cursor is on: a folder's path with a
// slash, or a file's path.
func ListCursor(m *ui.Model) string {
	rows := m.ListRows()
	row := rows[m.ListAt(rows)]
	if row.Dir != "" {
		return row.Dir + "/"
	}
	return m.Changes[row.File].Path
}

func CommentOn(t *testing.T, store *review.Store, path string) {
	t.Helper()
	if _, err := store.Add(review.Comment{Path: path, Side: review.New, Start: 1, End: 1, Text: "about " + path, Snippet: []string{"+new line of " + path}}); err != nil {
		t.Fatal(err)
	}
}
