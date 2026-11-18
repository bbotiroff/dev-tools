package run_test

import (
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// GIT_DIR and friends in the environment must not point the plugin at a
// different repository than the one it was asked to review.
func TestGitEnvironment_InheritedGitEnvironmentCannotRedirect(t *testing.T) {
	other := gittest.NewTestRepo(t)
	other.Write("other.txt", "x")
	other.Commit("other")

	r := &gittest.TestRepo{T: t, Dir: gittest.TempDir(t)}
	r.Git("init", "-q", "-b", "main")
	r.Write("mine.txt", "x")
	r.Commit("mine")
	r.Write("mine.txt", "changed")

	t.Setenv("GIT_DIR", filepath.Join(other.Dir, ".git"))
	t.Setenv("GIT_WORK_TREE", other.Dir)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(other.Dir, ".git", "index"))

	repo, err := git.Open(gittest.Ctx, r.Dir, gittest.TempDir(t))
	if err != nil {
		t.Fatal(err)
	}
	if repo.Root != r.Dir {
		t.Fatalf("Root = %q, want %q", repo.Root, r.Dir)
	}
	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M mine.txt")
}
