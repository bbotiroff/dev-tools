package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_PickBase_FiltersAndChooses(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "B")
	uitest.WantOnScreen(t, m, "develop", "main", "origin/develop", "origin/main")

	uitest.Press(m, "dev")
	uitest.WantOnScreen(t, m, "develop", "origin/develop")
	uitest.WantNotOnScreen(t, m, "origin/main")

	uitest.Press(m, "enter")
	if got := src.Last(); got.Kind != git.Branch || got.Base != "develop" {
		t.Errorf("scope = %+v, want branch against develop", got)
	}
	uitest.WantOnScreen(t, m, "feature.go", "develop")
}

func TestModel_PickBase_AcceptsARevisionThatIsNotABranch(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "B", "HEAD~2", "enter")

	if got := src.Last(); got.Base != "HEAD~2" {
		t.Errorf("base = %q, want the typed HEAD~2", got.Base)
	}
}
