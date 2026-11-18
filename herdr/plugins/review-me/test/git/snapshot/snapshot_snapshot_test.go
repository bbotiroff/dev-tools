package snapshot_test

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// Writing an object git already has makes git update that object's
// timestamp. A file put back to an earlier version is exactly that case.
func TestRepo_Snapshot_NothingUnderDotGitIsEvenTouched(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "version one\n")
	r.Write("b.txt", "b\n")
	r.Commit("first")
	r.Write("a.txt", "version two\n")
	r.Commit("second")
	r.Write("a.txt", "version one\n") // an uncommitted revert: this blob is already in the repository
	r.Write("untracked.txt", "b\n")   // and so is this one, under another name
	gittest.MakeStatDirty(r, "b.txt")
	r.Age()
	before := r.State()

	gittest.UseEverything(t, r)

	r.AssertUntouched(before)
}

func TestRepo_Snapshot_NeedsADataFolder(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	repo, err := git.Open(gittest.Ctx, r.Dir, "") // run outside Herdr: no plugin data folder
	if err != nil {
		t.Fatal(err)
	}
	before := r.State()

	if _, err := repo.Snapshot(gittest.Ctx); err == nil {
		t.Error("Snapshot succeeded without a data folder")
	}
	r.AssertUntouched(before)
}

func TestRepo_Snapshot_DescribesTheWorkingTree(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write(".gitignore", "*.log\n")
	r.Write("tracked.txt", "v1\n")
	r.Write("gone.txt", "deleted later\n")
	r.Commit("first")

	r.Write("tracked.txt", "v2\n")
	r.Remove("gone.txt")
	r.Write("small.txt", "a new file\n")
	r.Write("dir/nested.txt", "a new file in a new directory\n")
	r.Write("big.bin", strings.Repeat("x", git.MaxUntrackedBytes+1))
	r.Write("ignored.log", "ignored\n")
	repo := r.Open()

	tree, err := repo.Snapshot(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".gitignore", "dir/nested.txt", "small.txt", "tracked.txt"}
	if got := treeFiles(r, repo, tree); !reflect.DeepEqual(got, want) {
		t.Errorf("snapshot holds %v, want %v", got, want)
	}
	if got := r.GitEnv(privateStore(r, repo), "cat-file", "-p", tree+":tracked.txt"); got != "v2" {
		t.Errorf("snapshot of tracked.txt = %q, want the working-tree content", got)
	}
}

func TestRepo_Snapshot_BeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("first.txt", "x\n")
	repo := r.Open()

	tree, err := repo.Snapshot(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := treeFiles(r, repo, tree); !reflect.DeepEqual(got, []string{"first.txt"}) {
		t.Errorf("snapshot holds %v", got)
	}
}

func TestRepo_Snapshot_LeavesTheRepositoryUntouched(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Write("b.txt", "b\n")
	r.Commit("first")
	r.Write("a.txt", "modified\n")
	r.Write("staged.txt", "staged\n")
	r.Git("add", "staged.txt")
	r.Write("untracked.txt", "untracked\n")
	gittest.MakeStatDirty(r, "b.txt")
	repo := r.Open()
	before := r.State()

	if _, err := repo.Snapshot(gittest.Ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now()); err != nil {
		t.Fatal(err)
	}
	r.AssertUntouched(before)
	// What git itself reports must be unchanged too: nothing got staged.
	if status := r.Git("status", "--porcelain"); status != "M  staged.txt\n M a.txt\n?? untracked.txt" &&
		status != "M a.txt\nA  staged.txt\n?? untracked.txt" && !strings.Contains(status, "A  staged.txt") {
		t.Errorf("git status after snapshot:\n%s", status)
	}
}
