package snapshot_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// A turn start that fails must not destroy the record of the turn before it.
func TestRepo_StartTurn_AFailedTurnStartLeavesTheLastTurnAsItWas(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can read anything")
	}
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Write("b.txt", "one\n")
	r.Commit("first")
	repo := r.Open()
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("a.txt", "changed during the first turn\n")

	// The next turn start cannot read a tracked, modified file.
	r.Write("b.txt", "also changed\n")
	locked := filepath.Join(r.Dir, "b.txt")
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	_, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now())
	os.Chmod(locked, 0o644)
	if err == nil {
		t.Fatal("StartTurn succeeded although a modified file could not be read")
	}

	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.LastTurn})
	if err != nil {
		t.Fatalf("the last-turn scope is broken after a failed turn start: %v", err)
	}
	gittest.WantChanges(t, changes, "M a.txt", "M b.txt")
}

func TestRepo_StartTurn_ReplacesThePreviousTurn(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Commit("first")
	repo := r.Open()
	first := time.Date(2026, 11, 11, 9, 0, 0, 0, time.UTC)
	second := first.Add(time.Hour)

	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", first); err != nil {
		t.Fatal(err)
	}
	r.Write("a.txt", "changed in the first turn\n")
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p2", second); err != nil {
		t.Fatal(err)
	}

	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.LastTurn})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes) // nothing has changed since the second turn began
	turn, ok, err := repo.LastTurn()
	if err != nil || !ok {
		t.Fatalf("LastTurn: found %v, err %v", ok, err)
	}
	if turn.PaneID != "w1:p2" || !turn.StartedAt.Equal(second) {
		t.Errorf("turn = %+v, want the second one", turn)
	}
}

func TestRepo_StartTurn_GivesUpWhileAnotherSnapshotIsRunning(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Commit("first")
	repo := r.Open()
	old := git.LockWait
	git.LockWait = 150 * time.Millisecond
	defer func() { git.LockWait = old }()

	if err := os.MkdirAll(repo.DataDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(repo.DataDir(), "lock")
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); !errors.Is(err, git.ErrBusy) {
		t.Errorf("err = %v, want ErrBusy", err)
	}

	// A lock left behind by a killed process must not block forever.
	stale := time.Now().Add(-10 * time.Minute)
	if err := os.Chtimes(lock, stale, stale); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Errorf("a stale lock should be taken over, got %v", err)
	}
	if _, err := os.Stat(lock); err == nil {
		t.Error("the lock was not released")
	}
}
