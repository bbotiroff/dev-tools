package tree_test

import (
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// outline writes tree rows as indented text, folders ending in a slash.
func outline(rows []ui.TreeRow) []string {
	var out []string
	for _, row := range rows {
		text := strings.Repeat("  ", row.Depth) + row.Label
		if row.Dir != "" {
			text += "/"
		}
		out = append(out, text)
	}
	return out
}

func wantOutline(t *testing.T, changes []git.Change, folded map[string]bool, want ...string) {
	t.Helper()
	shut := map[ui.RowID]bool{}
	for dir := range folded {
		shut[ui.FolderKey(false, dir)] = true
	}
	if got := outline(ui.TreeRows(ui.TreeOrder(changes), shut)); !reflect.DeepEqual(got, want) {
		t.Errorf("tree:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
