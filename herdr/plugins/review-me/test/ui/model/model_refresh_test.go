package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Refresh_KeepsTheSelectedFile(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})
	uitest.Press(m, "j") // new.txt
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'M', Path: "a.go"},
		{Status: 'M', Path: "added-above.go"},
		{Status: '?', Path: "new.txt"},
	}
	asked := len(src.Asked)

	uitest.Press(m, "r")

	if len(src.Asked) != asked+1 {
		t.Error("r did not ask git again")
	}
	if got := m.Changes[m.Cursor].Path; got != "new.txt" {
		t.Errorf("cursor is on %q after refresh, want it to stay on new.txt", got)
	}
}

func TestModel_Refresh_WhenTheSelectedFileIsGone(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})
	uitest.Press(m, "end")
	src.ChangeLists[git.Uncommitted] = []git.Change{{Status: 'M', Path: "a.go"}}

	uitest.Press(m, "r")

	if m.Cursor != 0 {
		t.Errorf("cursor = %d, want 0 after the list shrank", m.Cursor)
	}
}
