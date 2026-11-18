package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Show_ScopeChangeFromTheDiffShowsTheNewScopesFile(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["feature.go"] = "@@ -0,0 +1 @@\n+a feature\n"
	m := uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "enter", "b")

	uitest.WantDrawn(t, m, uitest.Medium, "+a feature")
}

func TestModel_Show_ConfiguredBaseBranchIsUsedWithoutAskingGit(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{BaseBranch: "develop"})

	uitest.Press(m, "b")

	if got := src.Last(); got.Base != "develop" {
		t.Errorf("base = %q, want the configured develop", got.Base)
	}
	if src.BaseAsked != 0 {
		t.Error("git was asked for a default base although one is configured")
	}
}

func TestModel_Show_BranchWithoutABaseSaysHowToPickOne(t *testing.T) {
	src := uitest.NewSource()
	src.BaseErr = git.ErrNoBase
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "b")

	uitest.WantOnScreen(t, m, "No base branch", "B")
	uitest.WantNotOnScreen(t, m, "a.go")
}
