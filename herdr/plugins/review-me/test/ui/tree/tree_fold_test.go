package tree_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Fold_TheSameFolderFoldsSeparatelyInEachSection(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted][0].Staged = true // app/model.go; app/view.go is not
	m := uitest.Sized(src, uitest.Wide)

	uitest.GoToRow(t, m, "app/")
	uitest.Press(m, "enter") // fold it among the changes

	uitest.WantDrawn(t, m, uitest.Wide, " ▸ app ", " ▾ app ", "   M  model.go ")
	uitest.WantNotDrawn(t, m, uitest.Wide, "view.go ")
}

func TestModel_Fold_FoldedFoldersStayFoldedAfterARefresh(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)
	uitest.Press(m, "j", "enter") // fold "internal"

	uitest.Press(m, "r")

	uitest.WantDrawn(t, m, uitest.Wide, " ▸ internal ")
	uitest.WantNotDrawn(t, m, uitest.Wide, "pane.go ")
	if got := uitest.ListCursor(m); got != "internal/" {
		t.Errorf("after the refresh the cursor is on %q, want the folder it was on", got)
	}
}
