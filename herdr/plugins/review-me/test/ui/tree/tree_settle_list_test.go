package tree_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Whatever selects a file, the list shows it: its folders are unfolded.
func TestModel_SettleList_GoingToAFileInAFoldedFolderUnfoldsIt(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)
	uitest.Press(m, "j", "enter") // fold "internal"
	uitest.Press(m, "k")          // back on cmd/tool/main.go
	uitest.WantNotDrawn(t, m, uitest.Wide, "pane.go ")

	uitest.Press(m, "enter", "f") // into the diff, then the next file

	if got := uitest.ListCursor(m); got != "internal/app/pane.go" {
		t.Fatalf("f went to %q, want the next file", got)
	}
	uitest.WantDrawn(t, m, uitest.Wide, " ▾ internal ", "     A  pane.go ", "+new line of internal/app/pane.go")
}
