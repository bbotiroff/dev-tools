package stage_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_FilesOf_SpaceOnAFolderStagesEveryFileInIt(t *testing.T) {
	for _, folded := range []bool{false, true} {
		src := uitest.StagingSource()
		m := uitest.Sized(src, uitest.Wide)
		uitest.GoToRow(t, m, "app/")
		if folded {
			uitest.Press(m, "enter")
		}

		uitest.Press(m, uitest.Space)

		uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go", "app/view.go"})
		if got := uitest.CursorRow(m); got != "docs/notes.md" {
			t.Errorf("folded=%v: the cursor is on %q, want the next file that is not staged", folded, got)
		}
	}
}

func TestModel_FilesOf_SpaceOnAHeadingActsOnTheWholeSection(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)
	uitest.Press(m, uitest.Space) // app/model.go

	uitest.GoToRow(t, m, "Changes (3)")
	uitest.Press(m, uitest.Space)
	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go"}, []string{"app/view.go", "docs/notes.md", "main.go"})

	uitest.GoToRow(t, m, "Staged (4)")
	uitest.Press(m, uitest.Space)
	uitest.WantCalls(t, "unstage", src.UnstageCalls, []string{"app/model.go", "app/view.go", "docs/notes.md", "main.go"})
	uitest.WantNotDrawn(t, m, uitest.Wide, "Staged (")
}

func TestModel_FilesOf_VSelectsSeveralRowsAndSpaceStagesTheirFiles(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, "v", "j") // app/model.go and app/view.go
	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go", "app/view.go"})
	uitest.Press(m, uitest.Space) // the selection is over: this is the one file under the cursor
	uitest.WantCalls(t, "stage", src.StageCalls,
		[]string{"app/model.go", "app/view.go"}, []string{"docs/notes.md"})
}

// Found by an independent review: a selection that ended on an open folder's
// row staged every file in the folder, also the ones below the selection
// that were not highlighted. What is staged is what is highlighted.
func TestModel_FilesOf_ASelectionStagesExactlyTheHighlightedFiles(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted] = uitest.Changed("a/y.go", "c/z.go", "c/zz.go", "c/zzz.go")
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, "v", "j", "j") // a/y.go, the open folder c, and c/z.go
	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"a/y.go", "c/z.go"})
}

// A folded folder's files have no rows of their own. Its row stands for them.
func TestModel_FilesOf_AFoldedFolderInASelectionStandsForItsFiles(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted] = uitest.Changed("a/y.go", "c/z.go", "c/zz.go", "c/zzz.go")
	m := uitest.Sized(src, uitest.Wide)
	uitest.GoToRow(t, m, "c/")
	uitest.Press(m, "enter") // fold it
	uitest.GoToRow(t, m, "a/y.go")

	uitest.Press(m, "v", "j", uitest.Space) // a/y.go and the folded folder c

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"a/y.go", "c/z.go", "c/zz.go", "c/zzz.go"})
}
