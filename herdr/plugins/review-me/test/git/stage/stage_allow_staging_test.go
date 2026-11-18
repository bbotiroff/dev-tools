package stage_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// Staging has to be switched on for a repository handle, and only the pane
// does that. The turn hook, which runs with nobody watching, cannot stage.
func TestRepo_AllowStaging_ARepoThatWasNotGivenPermissionCannotStage(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("kept.txt", "kept\n")
	r.Commit("first")
	r.Write("new.txt", "new\n")
	r.Git("add", "kept.txt")
	repo := r.OpenUnattended() // as the turn hook opens it
	before := r.State()

	if _, err := repo.Stage(gittest.Ctx, []string{"new.txt"}); !errors.Is(err, git.ErrForbidden) {
		t.Errorf("Stage: err = %v, want ErrForbidden", err)
	}
	if _, err := repo.Unstage(gittest.Ctx, []string{"kept.txt"}); !errors.Is(err, git.ErrForbidden) {
		t.Errorf("Unstage: err = %v, want ErrForbidden", err)
	}
	if _, err := repo.Run(gittest.Ctx, git.Staging, []byte("new.txt\x00"), git.StageCommand...); !errors.Is(err, git.ErrForbidden) {
		t.Errorf("run in the staging mode: err = %v, want ErrForbidden", err)
	}
	r.AssertUntouched(before)
}
