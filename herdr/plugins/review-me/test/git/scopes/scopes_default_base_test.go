package scopes_test

import (
	"errors"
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
