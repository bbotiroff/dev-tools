package scopes_test

import (
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Changes_UncommittedListsEveryKindOfChange(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write(".gitignore", "*.log\n")
	r.Write("keep.txt", "unchanged\n")
	r.Write("mod.txt", "before\n")
	r.Write("del.txt", "going away\n")
	r.Write("old name.txt", "renamed with identical content\n")
	r.Commit("first")

	r.Write("mod.txt", "after\n")
	r.Remove("del.txt")
	r.Git("mv", "old name.txt", "new name.txt")
	r.Write("staged.txt", "added to the index\n")
	r.Git("add", "staged.txt")
	r.Write("untracked.txt", "new\n")
	r.Write("-dash.txt", "a name that looks like an option\n")
	r.Write("日本/файл.txt", "unicode path\n")
	r.Write("new\nline.txt", "a newline in the name\n")
	r.Write("ignored.log", "must not be listed\n")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	// What is staged comes first: "git mv" and "git add" both stage.
	gittest.WantChanges(t, changes,
		"R old name.txt -> new name.txt",
		"A staged.txt",
		"? -dash.txt",
		"D del.txt",
		"M mod.txt",
		`? new\nline.txt`,
		"? untracked.txt",
		"? 日本/файл.txt",
	)
}

func TestRepo_Changes_UncommittedInACleanRepositoryIsEmpty(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes)
}

func TestRepo_Changes_UncommittedBeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("staged.txt", "x")
	r.Git("add", "staged.txt")
	r.Write("untracked.txt", "x")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "A staged.txt", "? untracked.txt")
}

func TestRepo_Changes_UncommittedOnADetachedHead(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	r.Git("checkout", "-q", "--detach")
	r.Write("a.txt", "changed")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M a.txt")
}

func TestRepo_Changes_BranchListsCommittedAndUncommittedWorkSinceTheBase(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("base.txt", "base\n")
	r.Write("other.txt", "other\n")
	r.Commit("on main")
	r.Git("checkout", "-q", "-b", "feature")
	r.Write("feat.txt", "committed on the branch\n")
	r.Commit("on feature")
	// main moves on; that must not show up as a change on the branch.
	r.Git("checkout", "-q", "main")
	r.Write("main-only.txt", "later on main\n")
	r.Commit("main moves on")
	r.Git("checkout", "-q", "feature")
	r.Write("base.txt", "edited, not committed\n")
	r.Write("u.txt", "untracked\n")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Branch, Base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M base.txt", "A feat.txt", "? u.txt")
}

func TestRepo_Changes_BranchWithAnUnknownBaseIsAnError(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")

	if _, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Branch, Base: "no-such-branch"}); err == nil {
		t.Error("want an error for a base that does not exist")
	}
}

func TestRepo_Changes_CommitsScopeListsWhatThoseCommitsChanged(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	c1 := r.Commit("root")
	r.Write("a.txt", "two\n")
	r.Write("b.txt", "new\n")
	c2 := r.Commit("second")
	r.Remove("a.txt")
	c3 := r.Commit("third")
	repo := r.Open()

	t.Run("one commit", func(t *testing.T) {
		changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Commits, From: c2, To: c2})
		if err != nil {
			t.Fatal(err)
		}
		gittest.WantChanges(t, changes, "M a.txt", "A b.txt")
	})
	t.Run("a range", func(t *testing.T) {
		changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Commits, From: c2, To: c3})
		if err != nil {
			t.Fatal(err)
		}
		gittest.WantChanges(t, changes, "D a.txt", "A b.txt")
	})
	t.Run("the root commit", func(t *testing.T) {
		changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Commits, From: c1, To: c1})
		if err != nil {
			t.Fatal(err)
		}
		gittest.WantChanges(t, changes, "A a.txt")
	})
	t.Run("uncommitted work is not part of it", func(t *testing.T) {
		r.Write("dirty.txt", "x")
		defer r.Remove("dirty.txt")
		changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Commits, From: c3, To: c3})
		if err != nil {
			t.Fatal(err)
		}
		gittest.WantChanges(t, changes, "D a.txt")
	})
}

func TestRepo_Changes_ListingEveryScopeLeavesTheRepositoryUntouched(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Write("b.txt", "b\n")
	first := r.Commit("first")
	r.Git("checkout", "-q", "-b", "feature")
	r.Write("c.txt", "c\n")
	second := r.Commit("second")
	r.Write("a.txt", "modified\n")
	r.Write("untracked.txt", "untracked\n")
	gittest.MakeStatDirty(r, "b.txt")
	repo := r.Open()
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("after-turn.txt", "x\n")
	before := r.State()

	for _, scope := range []git.Scope{
		{Kind: git.Uncommitted},
		{Kind: git.Branch, Base: "main"},
		{Kind: git.Commits, From: first, To: second},
		{Kind: git.LastTurn},
	} {
		if _, err := repo.Changes(gittest.Ctx, scope); err != nil {
			t.Errorf("scope %+v: %v", scope, err)
		}
	}
	if _, err := repo.DefaultBase(gittest.Ctx); err != nil {
		t.Error(err)
	}
	if _, err := repo.Branches(gittest.Ctx); err != nil {
		t.Error(err)
	}
	if _, err := repo.Log(gittest.Ctx, 50); err != nil {
		t.Error(err)
	}
	r.AssertUntouched(before)
}

func TestRepo_Changes_LastTurnListsOnlyWhatChangedSinceTheTurnStarted(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Write("b.txt", "b\n")
	r.Write("c.txt", "c\n")
	r.Commit("first")
	// Already dirty when the turn starts: none of this is the turn's doing.
	r.Write("b.txt", "edited before the turn\n")
	r.Write("pre.txt", "untracked before the turn\n")
	r.Write("pre-untouched.txt", "untracked before the turn, never touched again\n")
	repo := r.Open()

	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("a.txt", "edited during the turn\n")
	r.Write("new.txt", "created during the turn\n")
	r.Remove("c.txt")
	r.Write("pre.txt", "edited again during the turn\n")

	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.LastTurn})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M a.txt", "D c.txt", "A new.txt", "M pre.txt")
}
