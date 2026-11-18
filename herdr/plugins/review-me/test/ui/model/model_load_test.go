package model_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Load_LastTurnWithoutARecordedTurnExplainsWhy(t *testing.T) {
	src := uitest.NewSource()
	src.Errs[git.LastTurn] = git.ErrNoTurn
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "t")

	uitest.WantOnScreen(t, m, "No turn recorded", "starts a turn")
}

func TestModel_Load_GitErrorsAreShown(t *testing.T) {
	src := uitest.NewSource()
	src.Errs[git.Uncommitted] = errors.New("git diff: exit 128: fatal: bad object HEAD")
	m := uitest.Start(src, ui.Options{})

	uitest.WantOnScreen(t, m, "bad object HEAD")
}

func TestModel_Load_TheListStartsOnTheFirstFileAndShowsItsDiff(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)

	if got := uitest.ListCursor(m); got != "cmd/tool/main.go" {
		t.Errorf("the list starts on %q, want the first file", got)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "+new line of cmd/tool/main.go", "1/5 files")
}
