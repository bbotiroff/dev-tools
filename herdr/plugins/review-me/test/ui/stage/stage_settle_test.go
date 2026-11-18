package stage_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// The cursor stays where it was among the changes, so that the next file is
// under it and space can be pressed again.
func TestModel_Settle_PressingSpaceAgainWalksDownTheChanges(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, uitest.Space, uitest.Space, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go"}, []string{"app/view.go"}, []string{"docs/notes.md"})
	if got := uitest.CursorRow(m); got != "main.go" {
		t.Errorf("the cursor is on %q, want the one file left", got)
	}

	uitest.Press(m, uitest.Space)
	uitest.WantDrawn(t, m, uitest.Wide, " Staged (4)")
	uitest.WantNotDrawn(t, m, uitest.Wide, "Changes (")
	if got := uitest.CursorRow(m); got != "staged app/model.go" {
		t.Errorf("with nothing left to stage the cursor is on %q, want the first staged file", got)
	}
}
