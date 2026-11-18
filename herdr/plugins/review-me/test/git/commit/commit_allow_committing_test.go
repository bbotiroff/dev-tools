package commit_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// Committing has to be switched on for a handle, and only the pane does
// that. A handle allowed to stage is not thereby allowed to commit.
func TestRepo_AllowCommitting_ARepoThatWasNotGivenPermissionCannotCommit(t *testing.T) {
	r, repo := gittest.Stageable(t) // may stage, may not commit
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	head := r.Git("rev-parse", "HEAD")

	if _, err := repo.CommitStaged(gittest.Ctx, "Not allowed", "", nil); !errors.Is(err, git.ErrForbidden) {
		t.Errorf("Commit: err = %v, want ErrForbidden", err)
	}
	if _, err := repo.Run(gittest.Ctx, git.Committing, []byte("Not allowed\n"), git.CommitCommand...); !errors.Is(err, git.ErrForbidden) {
		t.Errorf("run in the committing mode: err = %v, want ErrForbidden", err)
	}
	if now := r.Git("rev-parse", "HEAD"); now != head {
		t.Error("a commit was made")
	}
}
