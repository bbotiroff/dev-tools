package scopes_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Resolve_RevisionsThatLookLikeOptionsAreRejected(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	repo := r.Open()
	target := filepath.Join(gittest.TempDir(t), "written-by-git")

	for _, scope := range []git.Scope{
		{Kind: git.Branch, Base: "--output=" + target},
		{Kind: git.Commits, From: "--output=" + target, To: "HEAD"},
		{Kind: git.Commits, From: "HEAD", To: "--output=" + target},
	} {
		if _, err := repo.Changes(gittest.Ctx, scope); err == nil {
			t.Errorf("scope %+v: want an error for a revision that is really an option", scope)
		}
	}
	if _, err := os.Stat(target); err == nil {
		t.Error("git was talked into writing a file")
	}
}
