package gittest

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// Committable is a repository with one commit, opened the way the pane opens
// it: allowed to stage and to commit.
func Committable(t *testing.T) (*TestRepo, *git.Repo) {
	t.Helper()
	r, repo := Stageable(t)
	repo.AllowCommitting()
	return r, repo
}
