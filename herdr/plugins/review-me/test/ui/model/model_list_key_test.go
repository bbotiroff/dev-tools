package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_ListKey_CursorMovesAndStopsAtTheEnds(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})

	uitest.Press(m, "k", "up")
	if m.Cursor != 0 {
		t.Errorf("cursor = %d after moving up from the top, want 0", m.Cursor)
	}
	uitest.Press(m, "j", "down")
	if m.Cursor != 2 {
		t.Errorf("cursor = %d after two moves down, want 2", m.Cursor)
	}
	uitest.Press(m, "j", "j", "j")
	if m.Cursor != 2 {
		t.Errorf("cursor = %d after moving past the end, want 2", m.Cursor)
	}
	uitest.Press(m, "home")
	if m.Cursor != 0 {
		t.Errorf("cursor = %d after home, want 0", m.Cursor)
	}
	uitest.Press(m, "end")
	if m.Cursor != 2 {
		t.Errorf("cursor = %d after end, want 2", m.Cursor)
	}
}

func TestModel_ListKey_EscDropsASelectionInTheList(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, "v", "j", "esc", uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/view.go"})
}

func TestModel_ListKey_EnterFoldsAndUnfoldsAFolder(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)
	uitest.Press(m, "j") // the folder "internal"

	uitest.Press(m, "enter")
	uitest.WantDrawn(t, m, uitest.Wide, " ▸ internal ", " ▾ cmd/tool ", " M  README.md ")
	uitest.WantNotDrawn(t, m, uitest.Wide, "pane.go ", "▾ app", "▾ ui")
	if m.Focus != ui.FocusList {
		t.Error("enter on a folder moved into the diff")
	}

	uitest.Press(m, "j")
	if got := uitest.ListCursor(m); got != "README.md" {
		t.Errorf("below a folded folder the cursor went to %q, want what comes after it", got)
	}

	uitest.Press(m, "k", "enter")
	uitest.WantDrawn(t, m, uitest.Wide, " ▾ internal ", "     A  pane.go ")
}

func TestModel_ListKey_LeftAndRightFoldUnfoldAndMoveBetweenLevels(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)
	uitest.Press(m, "j", "j", "j") // internal/app/pane.go

	uitest.Press(m, "left")
	if got := uitest.ListCursor(m); got != "internal/app/" {
		t.Fatalf("left on a file went to %q, want its folder", got)
	}
	uitest.Press(m, "left")
	if !m.Folded[ui.FolderKey(false, "internal/app")] || uitest.ListCursor(m) != "internal/app/" {
		t.Fatalf("left on an open folder did not fold it (cursor on %q)", uitest.ListCursor(m))
	}
	uitest.Press(m, "left")
	if got := uitest.ListCursor(m); got != "internal/" {
		t.Fatalf("left on a folded folder went to %q, want the folder above", got)
	}

	uitest.Press(m, "j") // internal/app, still folded
	uitest.Press(m, "right")
	if m.Folded[ui.FolderKey(false, "internal/app")] {
		t.Fatal("right on a folded folder did not unfold it")
	}
	uitest.Press(m, "right")
	if got := uitest.ListCursor(m); got != "internal/app/pane.go" {
		t.Errorf("right on an open folder went to %q, want the first thing in it", got)
	}
	uitest.Press(m, "right")
	if got := uitest.ListCursor(m); got != "internal/app/pane.go" || m.Focus != ui.FocusList {
		t.Errorf("right on a file moved to %q (focus %v)", got, m.Focus)
	}
}
