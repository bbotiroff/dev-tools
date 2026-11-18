package scopes_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Uncommitted_ListsStagedAndUnstagedChangesApart(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("added.txt", "new and staged\n")
	r.Git("add", "added.txt")
	r.Write("untracked.txt", "new\n")

	gittest.WantListing(t, repo, "staged A added.txt", "M edited.txt", "? untracked.txt")
}

// As an editor shows it: a file with some changes staged and more made since
// is in both lists, and each entry has the diff of its own half.
func TestRepo_Uncommitted_AFilePartlyStagedIsListedInBothWithItsOwnDiff(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	r.Write("edited.txt", "ONE\ntwo\nthree\n")

	gittest.WantListing(t, repo, "staged M edited.txt", "M edited.txt")

	staged, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, git.Change{Status: 'M', Path: "edited.txt", Staged: true})
	if err != nil {
		t.Fatal(err)
	}
	if text := string(staged); !strings.Contains(text, "-one\n+ONE\n") || strings.Contains(text, "three") {
		t.Errorf("the staged entry's diff is not the last commit against the index:\n%s", text)
	}
	unstaged, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, git.Change{Status: 'M', Path: "edited.txt"})
	if err != nil {
		t.Fatal(err)
	}
	if text := string(unstaged); !strings.Contains(text, "+three\n") || strings.Contains(text, "-one") {
		t.Errorf("the unstaged entry's diff is not the index against the file:\n%s", text)
	}
}

func TestRepo_Uncommitted_StagedChangesAreListedBeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("first.txt", "staged\n")
	r.Git("add", "first.txt")
	r.Write("second.txt", "not staged\n")

	gittest.WantListing(t, r.Open(), "staged A first.txt", "? second.txt")
}

func TestRepo_Uncommitted_AConflictedFileIsListedOnceAmongTheChanges(t *testing.T) {
	_, repo := gittest.Conflicted(t)

	gittest.WantListing(t, repo, "U both.txt")
}
