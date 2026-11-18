package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_GlobalKey_TabSwitchesBetweenTheListAndTheDiff(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)

	uitest.Press(m, "tab")
	uitest.WantDrawn(t, m, uitest.Medium, "+func renewed()")
	uitest.Press(m, "tab")
	uitest.WantDrawn(t, m, uitest.Medium, "A  new.txt")
}

func TestModel_GlobalKey_BarCyclesTheDiffView(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Huge)
	sameRow := func() bool {
		return strings.Contains(uitest.RowWith(t, m, uitest.Huge, "func old()"), "func renewed()")
	}
	if !sameRow() {
		t.Fatal("auto on a very wide pane should be side by side")
	}
	uitest.Press(m, "|")
	if sameRow() {
		t.Error("after one |, want the unified view")
	}
	uitest.Press(m, "|")
	if !sameRow() {
		t.Error("after two |, want the split view")
	}

	// On a pane too narrow for it, auto stays unified but split can be forced.
	n := uitest.Sized(uitest.NewSource(), uitest.Wide)
	if strings.Contains(uitest.RowWith(t, n, uitest.Wide, "func old()"), "func renewed()") {
		t.Error("auto chose the split view in a pane too narrow for it")
	}
	uitest.Press(n, "|", "|")
	if !strings.Contains(uitest.RowWith(t, n, uitest.Wide, "func old()"), "func renewed()") {
		t.Error("the split view could not be forced")
	}
}

func TestModel_GlobalKey_ScopeKeysSwitchScope(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "b")
	if got := src.Last(); got.Kind != git.Branch || got.Base != "origin/main" {
		t.Errorf("after b: %+v", got)
	}
	uitest.WantOnScreen(t, m, "feature.go")
	uitest.WantNotOnScreen(t, m, "a.go")

	uitest.Press(m, "t")
	if src.Last().Kind != git.LastTurn {
		t.Errorf("after t: %+v", src.Last())
	}
	uitest.WantOnScreen(t, m, "gone.go")

	uitest.Press(m, "u")
	if src.Last().Kind != git.Uncommitted {
		t.Errorf("after u: %+v", src.Last())
	}
	uitest.WantOnScreen(t, m, "a.go")
}

func TestModel_GlobalKey_GAfterPickingReusesTheCommitsAndCapitalGPicksAgain(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})
	uitest.Press(m, "g", "enter", "u")

	uitest.Press(m, "g")
	if got := src.Last(); got.Kind != git.Commits || got.From != strings.Repeat("c", 40) {
		t.Errorf("g did not return to the picked commit: %+v", got)
	}
	uitest.WantNotOnScreen(t, m, "newest change")

	uitest.Press(m, "G")
	uitest.WantOnScreen(t, m, "newest change")
}
