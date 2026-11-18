package model_test

import (
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_EmptyMessage_AnEmptyScopeSaysSo(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = nil
	src.ChangeLists[git.Branch] = nil
	src.ChangeLists[git.LastTurn] = nil
	started := time.Date(2026, 11, 11, 14, 5, 0, 0, time.Local)
	src.Turn = &git.Turn{StartedAt: started}
	m := uitest.Start(src, ui.Options{})

	uitest.WantOnScreen(t, m, "No uncommitted changes")
	uitest.Press(m, "b")
	uitest.WantOnScreen(t, m, "No changes since origin/main")
	uitest.Press(m, "t")
	uitest.WantOnScreen(t, m, "Nothing has changed since the last turn started", "14:05")
}
