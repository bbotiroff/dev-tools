package scopes_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_MarkOutgrown_ANewFileThatOutgrewTheSizeLimitIsShownAsChangedNotDeleted(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	r.Write("log.txt", "small at first\n")
	repo := r.Open()
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("log.txt", strings.Repeat("x\n", git.MaxUntrackedBytes/2+1))

	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.LastTurn})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M log.txt")
	if _, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.LastTurn}, changes[0]); !errors.Is(err, git.ErrTooLarge) {
		t.Errorf("Diff err = %v, want ErrTooLarge", err)
	}
}
