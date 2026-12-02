package scopes_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_DefaultBase_SkipsARemoteDefaultThatDoesNotExist(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	// origin/HEAD names a branch that was deleted.
	r.Git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")

	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "main" {
		t.Errorf("DefaultBase = %q, %v; want main", got, err)
	}
}

func TestRepo_DefaultBase_PrefersTheRemoteDefaultThenMainThenMaster(t *testing.T) {
	t.Run("what origin/HEAD points to", func(t *testing.T) {
		r := gittest.NewTestRepo(t)
		r.Write("a.txt", "a")
		head := r.Commit("first")
		r.Git("update-ref", "refs/remotes/origin/trunk", head)
		r.Git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
		if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "origin/trunk" {
			t.Errorf("DefaultBase = %q, %v; want origin/trunk", got, err)
		}
	})
	t.Run("main when there is no remote", func(t *testing.T) {
		r := gittest.NewTestRepo(t)
		r.Write("a.txt", "a")
		r.Commit("first")
		if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "main" {
			t.Errorf("DefaultBase = %q, %v; want main", got, err)
		}
	})
	t.Run("master when there is no main", func(t *testing.T) {
		r := gittest.NewTestRepo(t)
		r.Git("checkout", "-q", "-b", "master")
		r.Write("a.txt", "a")
		r.Commit("first")
		if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "master" {
			t.Errorf("DefaultBase = %q, %v; want master", got, err)
		}
	})
	t.Run("an error when nothing fits", func(t *testing.T) {
		r := gittest.NewTestRepo(t)
		r.Git("checkout", "-q", "-b", "trunk")
		r.Write("a.txt", "a")
		r.Commit("first")
		if _, err := r.Open().DefaultBase(gittest.Ctx); !errors.Is(err, git.ErrNoBase) {
			t.Errorf("err = %v, want ErrNoBase", err)
		}
	})
}

// stacked is a repository with a gh-stack stack dev → a → b → c, each branch
// one commit above the one below, and an origin/HEAD that the stack must win
// over. main is the repository's first branch, below dev.
func stacked(t *testing.T) *gittest.TestRepo {
	t.Helper()
	r := gittest.NewTestRepo(t)
	r.Write("base.txt", "base")
	head := r.Commit("base")
	r.Git("update-ref", "refs/remotes/origin/trunk", head)
	r.Git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	for _, name := range []string{"dev", "a", "b", "c"} {
		r.Git("checkout", "-q", "-b", name)
		r.Write(name+".txt", name)
		r.Commit(name)
	}
	gittest.WriteStack(r, []string{"dev", "a", "b", "c"})
	return r
}

func TestRepo_DefaultBase_IsTheBranchBelowInAGhStackStack(t *testing.T) {
	r := stacked(t)
	for branch, want := range map[string]string{"c": "b", "b": "a", "a": "dev"} {
		r.Git("checkout", "-q", branch)
		if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != want {
			t.Errorf("on %s: DefaultBase = %q, %v; want %s", branch, got, err, want)
		}
	}
}

func TestRepo_DefaultBase_TheTrunkIsTheRemoteOneWhenThereIsOne(t *testing.T) {
	// As on GitHub, the bottom branch's pull request compares with the
	// remote trunk: a local dev left behind would list other people's work.
	r := stacked(t)
	r.Git("checkout", "-q", "a")
	r.Git("update-ref", "refs/remotes/origin/dev", r.Git("rev-parse", "a"))
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "origin/dev" {
		t.Errorf("DefaultBase = %q, %v; want origin/dev", got, err)
	}
	// Branches above the bottom one still compare with the local branch below.
	r.Git("checkout", "-q", "b")
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "a" {
		t.Errorf("on b: DefaultBase = %q, %v; want a", got, err)
	}
}

func TestRepo_DefaultBase_SkipsStackBranchesThatAreGone(t *testing.T) {
	r := stacked(t)
	r.Git("checkout", "-q", "c")
	r.Git("branch", "-q", "-D", "b")
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "a" {
		t.Errorf("b deleted: DefaultBase = %q, %v; want a", got, err)
	}
	r.Git("branch", "-q", "-D", "a")
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "dev" {
		t.Errorf("a and b deleted: DefaultBase = %q, %v; want dev", got, err)
	}
}

func TestRepo_DefaultBase_SkipsStackBranchesWhosePullRequestWasMerged(t *testing.T) {
	// As gh stack retargets the pull request: past the merged ones, to the trunk.
	r := stacked(t)
	r.Git("checkout", "-q", "c")
	gittest.WriteStack(r, []string{"dev", "a", "b merged", "c"})
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "a" {
		t.Errorf("b merged: DefaultBase = %q, %v; want a", got, err)
	}
	gittest.WriteStack(r, []string{"dev", "a merged", "b merged", "c"})
	if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != "dev" {
		t.Errorf("a and b merged: DefaultBase = %q, %v; want dev", got, err)
	}
}

func TestRepo_DefaultBase_ReadsTheStackFromALinkedWorktree(t *testing.T) {
	r := stacked(t)
	r.Git("checkout", "-q", "main")
	dir := filepath.Join(gittest.TempDir(t), "wt")
	r.Git("worktree", "add", "-q", dir, "c")

	repo, err := git.Open(gittest.Ctx, dir, gittest.TempDir(t))
	if err != nil {
		t.Fatal(err)
	}
	if got, err := repo.DefaultBase(gittest.Ctx); err != nil || got != "b" {
		t.Errorf("DefaultBase = %q, %v; want b", got, err)
	}
}

func TestRepo_DefaultBase_GoesOnAsBeforeWhenTheStackSaysNothing(t *testing.T) {
	// The answer without a stack: what origin/HEAD points to.
	const before = "origin/trunk"
	cases := map[string]func(r *gittest.TestRepo){
		"a branch in no stack": func(r *gittest.TestRepo) { r.Git("checkout", "-q", "-b", "other") },
		"no stack file": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "b")
			if err := os.Remove(filepath.Join(r.Git("rev-parse", "--path-format=absolute", "--git-common-dir"), "gh-stack")); err != nil {
				t.Fatal(err)
			}
		},
		"an empty stack file": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "b")
			gittest.WriteStackFile(r, "")
		},
		"a stack file that is not JSON": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "b")
			gittest.WriteStackFile(r, "{not json")
		},
		"a stack file that is a symlink, which could point anywhere": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "b")
			common := r.Git("rev-parse", "--path-format=absolute", "--git-common-dir")
			real := filepath.Join(gittest.TempDir(t), "elsewhere")
			if err := os.Rename(filepath.Join(common, "gh-stack"), real); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(real, filepath.Join(common, "gh-stack")); err != nil {
				t.Fatal(err)
			}
		},
		"a detached HEAD": func(r *gittest.TestRepo) { r.Git("checkout", "-q", "--detach", "b") },
		"a branch in two stacks with different parents": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "b")
			gittest.WriteStack(r, []string{"dev", "a", "b"}, []string{"dev", "c", "b"})
		},
		"a first branch whose trunk is gone": func(r *gittest.TestRepo) {
			r.Git("checkout", "-q", "a")
			gittest.WriteStack(r, []string{"gone", "a", "b"})
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			r := stacked(t)
			setup(r)
			if got, err := r.Open().DefaultBase(gittest.Ctx); err != nil || got != before {
				t.Errorf("DefaultBase = %q, %v; want %s", got, err, before)
			}
		})
	}
}
