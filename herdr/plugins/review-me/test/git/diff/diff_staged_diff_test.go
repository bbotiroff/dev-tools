package diff_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// What is sent to the program that writes the commit message: the staged
// changes, and nothing that is not staged.
func TestRepo_StagedDiff_HoldsOnlyWhatIsStaged(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\ntwo\n")
	r.Commit("first")
	r.Write("a.txt", "one\nTWO\n")
	r.Git("add", "a.txt")
	r.Write("a.txt", "one\nTWO\nnot staged\n")
	r.Write("new.txt", "untracked\n")

	patch, err := r.Open().StagedDiff(gittest.Ctx, false)

	if err != nil {
		t.Fatal(err)
	}
	wantLines(t, string(patch), "-two", "+TWO")
	unwantedText(t, string(patch), "not staged", "new.txt", "untracked", "\x1b[")
}

func TestRepo_StagedDiff_SummarisesTheStagedFiles(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "two\n")
	r.Write("b.txt", "new\n")
	r.Git("add", "a.txt", "b.txt")

	stat, err := r.Open().StagedDiff(gittest.Ctx, true)

	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"a.txt", "b.txt", "2 files changed"} {
		if !strings.Contains(string(stat), want) {
			t.Errorf("summary has no %q:\n%s", want, stat)
		}
	}
	unwantedText(t, string(stat), "+two", "@@")
}

func TestRepo_StagedDiff_WorksBeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "first line\n")
	r.Git("add", "a.txt")

	patch, err := r.Open().StagedDiff(gittest.Ctx, false)

	if err != nil {
		t.Fatal(err)
	}
	wantLines(t, string(patch), "+first line")
}

// The staged diff is what is sent for a commit message. git would show it
// through an external diff program or a textconv driver, or run a filter,
// if the repository asked it to; none of them may run.
func TestRepo_StagedDiff_RunsNoProgramTheRepositoryNames(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")

	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-program")
	gittest.WriteScript(t, program, script)
	r.Git("config", "diff.external", program)
	r.Git("config", "diff.d.textconv", program)
	r.Git("config", "filter.x.clean", program)
	r.Git("config", "filter.x.smudge", program)
	r.Write(".gitattributes", "*.txt diff=d filter=x\n")
	r.Write("a.txt", "two\n")
	r.Git("-c", "filter.x.clean=", "-c", "filter.x.smudge=", "add", ".gitattributes", "a.txt")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	repo := r.Open()
	patch, err := repo.StagedDiff(gittest.Ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.StagedDiff(gittest.Ctx, true); err != nil {
		t.Fatal(err)
	}

	gittest.AssertNeverRan(t, path, "a program the repository names")
	wantLines(t, string(patch), "-one", "+two")
}
