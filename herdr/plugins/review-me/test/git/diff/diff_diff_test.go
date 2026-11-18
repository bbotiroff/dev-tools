package diff_test

import (
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Diff_OfAModifiedFile(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\ntwo\nthree\n")
	r.Commit("first")
	r.Write("a.txt", "one\nTWO\nthree\n")

	patch := patchOf(t, r.Open(), git.Scope{Kind: git.Uncommitted}, "a.txt")

	wantLines(t, patch, "@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " three")
	unwantedText(t, patch, "\x1b[") // never coloured by git
}

func TestRepo_Diff_OfDeletedStagedAndRenamedFiles(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("gone.txt", "bye\n")
	r.Write("old.txt", "line one\nline two\nline three\nline four\n")
	r.Commit("first")
	r.Remove("gone.txt")
	r.Write("staged.txt", "fresh\n")
	r.Git("add", "staged.txt")
	r.Git("mv", "old.txt", "new.txt")
	r.Write("new.txt", "line one\nline two\nline three\nline FOUR\n")
	repo := r.Open()

	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, "gone.txt"), "@@ -1 +0,0 @@", "-bye")
	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, "staged.txt"), "@@ -0,0 +1 @@", "+fresh")

	// "git mv" staged the rename; the edit made afterwards is not staged. So
	// the file is listed twice, and each entry shows its own part.
	diffOf := func(change git.Change) string {
		patch, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, change)
		if err != nil {
			t.Fatal(err)
		}
		return string(patch)
	}
	renamed := diffOf(git.Change{Status: 'R', Path: "new.txt", OldPath: "old.txt", Staged: true})
	wantLines(t, renamed, "rename from old.txt", "rename to new.txt")
	unwantedText(t, renamed, "-line one") // a rename, not a delete plus an add
	wantLines(t, diffOf(git.Change{Status: 'M', Path: "new.txt"}), "-line four", "+line FOUR")
}

func TestRepo_Diff_OfBinaryFiles(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("tracked.bin", "\x00\x01\x02 one")
	r.Commit("first")
	r.Write("tracked.bin", "\x00\x01\x02 two")
	r.Write("new.bin", "PNG\x00\x00\x00data")
	repo := r.Open()

	for _, path := range []string{"tracked.bin", "new.bin"} {
		patch := patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, path)
		if !strings.Contains(patch, "Binary files ") {
			t.Errorf("%s: want a binary notice, got %q", path, patch)
		}
		unwantedText(t, patch, "\x00")
	}
}

func TestRepo_Diff_TreatsFileNamesLiterally(t *testing.T) {
	r := gittest.NewTestRepo(t)
	for _, name := range []string{"*.txt", "-dash.txt", "a b.txt", "日本/файл.txt", "new\nline.txt", "plain.txt"} {
		r.Write(name, "before "+name+"\n")
	}
	r.Commit("first")
	for _, name := range []string{"*.txt", "-dash.txt", "a b.txt", "日本/файл.txt", "new\nline.txt", "plain.txt"} {
		r.Write(name, "after "+name+"\n")
	}
	repo := r.Open()

	for _, name := range []string{"*.txt", "-dash.txt", "a b.txt", "日本/файл.txt", "new\nline.txt"} {
		patch := patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, name)
		wantLines(t, patch, "-before "+strings.Split(name, "\n")[0])
		// "*.txt" is one file's name, not a pattern matching the others.
		unwantedText(t, patch, "after plain.txt")
	}
}

func TestRepo_Diff_InTheBranchScopeCoversCommittedAndUncommittedWork(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "base\n")
	r.Commit("on main")
	r.Git("checkout", "-q", "-b", "feature")
	r.Write("a.txt", "base\ncommitted on the branch\n")
	r.Commit("on feature")
	r.Write("a.txt", "base\ncommitted on the branch\nnot committed yet\n")

	patch := patchOf(t, r.Open(), git.Scope{Kind: git.Branch, Base: "main"}, "a.txt")

	wantLines(t, patch, " base", "+committed on the branch", "+not committed yet")
}

func TestRepo_Diff_InTheCommitsScopeShowsOnlyThoseCommits(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "one\ntwo\n")
	second := r.Commit("second")
	r.Write("a.txt", "one\ntwo\nthree\n")
	r.Commit("third")
	r.Write("a.txt", "one\ntwo\nthree\nuncommitted\n")

	patch := patchOf(t, r.Open(), git.Scope{Kind: git.Commits, From: second, To: second}, "a.txt")

	wantLines(t, patch, " one", "+two")
	unwantedText(t, patch, "three", "uncommitted")
}

func TestRepo_Diff_InTheLastTurnScopeShowsOnlyTheTurnsChanges(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "committed\n")
	r.Commit("first")
	r.Write("a.txt", "committed\nedited before the turn\n")
	r.Write("new.txt", "created before the turn\n")
	repo := r.Open()
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("a.txt", "committed\nedited before the turn\nedited during the turn\n")
	r.Write("new.txt", "created before the turn\nextended during the turn\n")
	r.Write("born.txt", "created during the turn\n")

	a := patchOf(t, repo, git.Scope{Kind: git.LastTurn}, "a.txt")
	wantLines(t, a, " edited before the turn", "+edited during the turn")
	unwantedText(t, a, "+edited before the turn")
	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.LastTurn}, "new.txt"), " created before the turn", "+extended during the turn")
	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.LastTurn}, "born.txt"), "+created during the turn")
}

func TestRepo_Diff_WithoutAPriorListStillWorks(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "two\n")

	patch, err := r.Open().Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, git.Change{Status: 'M', Path: "a.txt"})
	if err != nil {
		t.Fatal(err)
	}
	wantLines(t, string(patch), "-one", "+two")
}

func TestRepo_Diff_ReadingEveryDiffLeavesTheRepositoryUntouched(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Write("b.txt", "b\n")
	r.Write("c.txt", "c\n")
	first := r.Commit("first")
	r.Git("checkout", "-q", "-b", "feature")
	r.Write("d.txt", "d\n")
	second := r.Commit("second")
	r.Write("a.txt", "modified\n")
	r.Remove("c.txt")
	r.Write("untracked.txt", "untracked\n")
	gittest.MakeStatDirty(r, "b.txt")
	repo := r.Open()
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.Write("after-turn.txt", "x\n")
	r.Write("a.txt", "modified again\n")
	before := r.State()

	for _, scope := range []git.Scope{
		{Kind: git.Uncommitted},
		{Kind: git.Branch, Base: "main"},
		{Kind: git.Commits, From: first, To: second},
		{Kind: git.LastTurn},
	} {
		changes, err := repo.Changes(gittest.Ctx, scope)
		if err != nil {
			t.Fatalf("scope %+v: %v", scope, err)
		}
		if len(changes) == 0 {
			t.Errorf("scope %+v: no changes, so nothing was exercised", scope)
		}
		for _, change := range changes {
			if _, err := repo.Diff(gittest.Ctx, scope, change); err != nil {
				t.Errorf("scope %+v, %s: %v", scope, change.Path, err)
			}
		}
	}
	r.AssertUntouched(before)
}
