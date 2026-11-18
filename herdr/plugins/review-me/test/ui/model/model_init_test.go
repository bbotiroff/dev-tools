package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Init_OpensInUncommittedAndListsTheChanges(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	if src.Last().Kind != git.Uncommitted {
		t.Errorf("first scope = %v, want uncommitted", src.Last().Kind)
	}
	uitest.WantOnScreen(t, m, "my-project", "M  a.go", "A  new.txt", "R  old.go → renamed.go", "3 files")
}

func TestModel_Init_OpensInTheConfiguredScope(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{DefaultScope: git.Branch})

	if got := src.Last(); got.Kind != git.Branch || got.Base != "origin/main" {
		t.Errorf("first scope = %+v, want branch against origin/main", got)
	}
	uitest.WantOnScreen(t, m, "feature.go", "origin/main")
}
