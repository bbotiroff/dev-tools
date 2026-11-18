package stage_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// More than this in one key press is refused whole. git is stopped after a
// fixed time, and hashing very large files could take longer than that.
func TestRepo_ReadyToStage_StagingMoreThanTheSizeLimitIsRefusedWhole(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("small.txt", "small\n")
	r.Write("large.bin", strings.Repeat("x", 3000))
	git.MaxStageBytes = 2000
	t.Cleanup(func() { git.MaxStageBytes = 256 << 20 })

	_, err := repo.Stage(gittest.Ctx, []string{"small.txt", "large.bin"})

	if err == nil || !strings.Contains(err.Error(), "stage") {
		t.Errorf("err = %v, want a refusal for the size", err)
	}
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "" {
		t.Errorf("something was staged: %q", staged)
	}
}
