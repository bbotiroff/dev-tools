package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_PickCommits_GOpensTheCommitListAndEnterShowsThatCommit(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "g")
	uitest.WantOnScreen(t, m, "newest change", "middle change", "oldest change", "ccccccc")
	if src.Last().Kind == git.Commits {
		t.Fatal("the commits scope loaded before a commit was picked")
	}

	uitest.Press(m, "down", "enter")

	want := git.Scope{Kind: git.Commits, From: strings.Repeat("b", 40), To: strings.Repeat("b", 40)}
	if got := src.Last(); got != want {
		t.Errorf("scope = %+v\nwant    %+v", got, want)
	}
	uitest.WantOnScreen(t, m, "committed.go", "bbbbbbb")
	uitest.WantNotOnScreen(t, m, "newest change")
}

func TestModel_PickCommits_ARangeMarkedFromTheOlderEndIsTheSameRange(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "G", "down", "down", "tab", "up", "up", "enter")

	want := git.Scope{Kind: git.Commits, From: strings.Repeat("a", 40), To: strings.Repeat("c", 40)}
	if got := src.Last(); got != want {
		t.Errorf("scope = %+v\nwant    %+v", got, want)
	}
}
