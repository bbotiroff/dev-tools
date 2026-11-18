package diff_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// changeOf finds one path in a scope's list, the way the pane does.
func changeOf(t *testing.T, repo *git.Repo, scope git.Scope, path string) git.Change {
	t.Helper()
	changes, err := repo.Changes(gittest.Ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range changes {
		if change.Path == path {
			return change
		}
	}
	t.Fatalf("%q is not among the changes: %s", path, gittest.ChangesText(changes))
	return git.Change{}
}

// numbered is a file of n lines, "line 1" to "line n", with some lines replaced.
func numbered(n int, replaced map[int]string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		line, ok := replaced[i]
		if !ok {
			line = fmt.Sprintf("line %d", i)
		}
		b.WriteString(line + "\n")
	}
	return b.String()
}

func TestRepo_WholeDiff_ShowsEveryLineOfTheFileAroundItsChange(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", numbered(20, nil))
	r.Commit("first")
	r.Write("a.txt", numbered(20, map[int]string{10: "LINE TEN"}))
	repo := r.Open()
	scope := git.Scope{Kind: git.Uncommitted}
	change := changeOf(t, repo, scope, "a.txt")

	whole, err := repo.WholeDiff(gittest.Ctx, scope, change)
	if err != nil {
		t.Fatal(err)
	}

	patch := string(whole)
	wantLines(t, patch, "@@ -1,20 +1,20 @@", " line 1", " line 9", "-line 10", "+LINE TEN", " line 11", " line 20")
	if n := strings.Count(patch, "\n@@ "); n != 1 {
		t.Errorf("the whole file came in %d hunks, want one:\n%s", n, patch)
	}
	// Diff itself still gives only the changes.
	short, err := repo.Diff(gittest.Ctx, scope, change)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(short), "diff ") || !strings.Contains(string(short), "\n@@ -7,7 +7,7 @@") {
		t.Errorf("Diff no longer gives three lines of context:\n%s", short)
	}
	unwantedText(t, string(short), " line 1\n")
}

func TestRepo_WholeDiff_InTheBranchScopeComparesTheSameTrees(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", numbered(30, nil))
	r.Commit("on main")
	r.Git("checkout", "-q", "-b", "feature")
	r.Write("a.txt", numbered(30, map[int]string{5: "committed on the branch"}))
	r.Commit("on feature")
	r.Write("a.txt", numbered(30, map[int]string{5: "committed on the branch", 25: "not committed yet"}))
	repo := r.Open()
	scope := git.Scope{Kind: git.Branch, Base: "main"}

	whole, err := repo.WholeDiff(gittest.Ctx, scope, changeOf(t, repo, scope, "a.txt"))
	if err != nil {
		t.Fatal(err)
	}

	wantLines(t, string(whole), "@@ -1,30 +1,30 @@", " line 1",
		"-line 5", "+committed on the branch", " line 15", "-line 25", "+not committed yet", " line 30")
}

func TestRepo_WholeDiff_AFileTooLargeToShowWholeIsRefusedButItsChangesAreNot(t *testing.T) {
	r := gittest.NewTestRepo(t)
	padding := strings.Repeat("x", 90)
	lines := map[int]string{}
	for i := 1; i <= 24000; i++ { // about 2.3 MB, past the 2 MiB a diff may be
		lines[i] = fmt.Sprintf("%05d %s", i, padding)
	}
	r.Write("big.txt", numbered(24000, lines))
	r.Commit("first")
	lines[12000] = "the one changed line"
	r.Write("big.txt", numbered(24000, lines))
	repo := r.Open()
	scope := git.Scope{Kind: git.Uncommitted}
	change := changeOf(t, repo, scope, "big.txt")

	if _, err := repo.WholeDiff(gittest.Ctx, scope, change); !errors.Is(err, git.ErrTooLarge) {
		t.Errorf("WholeDiff of a 2.3 MB file: err = %v, want ErrTooLarge", err)
	}
	short, err := repo.Diff(gittest.Ctx, scope, change)
	if err != nil {
		t.Fatalf("Diff of the same file: %v", err)
	}
	wantLines(t, string(short), "+the one changed line")
}
