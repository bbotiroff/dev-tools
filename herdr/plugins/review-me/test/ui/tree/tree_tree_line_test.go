package tree_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_TreeLine_TheListIsDrawnAsATree(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)

	text := uitest.DrawnText(m, uitest.Wide)
	for _, want := range []string{
		" ▾ cmd/tool ",
		"   M  main.go ",
		" ▾ internal ",
		"   ▾ app ",
		"     A  pane.go ",
		"     M  send.go ",
		"   ▾ ui ",
		"     A  tree.go ",
		" M  README.md ",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the list does not show %q:\n%s", want, text)
		}
	}
	uitest.WantNotDrawn(t, m, uitest.Wide, "internal/app/pane.go ") // the full path is not repeated on every row
}

// Folding a folder must not hide that comments are waiting in it.
func TestModel_TreeLine_AFoldedFolderShowsTheUnsentCommentsInIt(t *testing.T) {
	store, _ := review.Open("")
	uitest.CommentOn(t, store, "internal/app/send.go")
	uitest.CommentOn(t, store, "internal/ui/tree.go")
	m := uitest.Start(uitest.NestedSource(), ui.Options{Comments: store})
	m.Update(tty.Resize{Width: uitest.Wide, Height: 30})

	uitest.WantDrawn(t, m, uitest.Wide, "M  send.go  (1)", "A  tree.go  (1)")
	uitest.WantNotDrawn(t, m, uitest.Wide, "▾ internal  (")

	uitest.Press(m, "j", "enter") // fold "internal"

	uitest.WantDrawn(t, m, uitest.Wide, " ▸ internal  (2)")
}

func TestModel_TreeLine_TheTreeIsDrawnInANarrowPaneToo(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Narrow)

	uitest.WantDrawn(t, m, uitest.Narrow, " ▾ cmd/tool", "   M  main.go", " M  README.md")
}

// A row of joined folders can be longer than the list is wide. What is cut
// is its beginning: the folder the files are in is the part to keep.
func TestModel_TreeLine_ALongRowOfJoinedFoldersKeepsItsLastFolder(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = uitest.Changed("a/very/deeply/nested/directory/structure/that/goes/on/and/on/important_file.go")
	m := uitest.Start(src, ui.Options{})
	m.Update(tty.Resize{Width: 40, Height: 20})

	row := uitest.RowWith(t, m, 40, "▾")
	if !strings.Contains(row, "goes/on/and/on") || !strings.Contains(row, "…") {
		t.Errorf("the folder row lost the folder the file is in: %q", row)
	}
}
