package snapshot_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_LastTurn_WithoutARecordedTurn(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Commit("first")
	repo := r.Open()

	if _, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.LastTurn}); !errors.Is(err, git.ErrNoTurn) {
		t.Errorf("err = %v, want ErrNoTurn", err)
	}
	if _, ok, err := repo.LastTurn(); ok || err != nil {
		t.Errorf("LastTurn = found %v, err %v; want not found", ok, err)
	}
}
