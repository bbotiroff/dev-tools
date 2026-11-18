package run_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestOpen_AGitBinaryInsideTheRepositoryIsNotUsed(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	path, script := gittest.Marker(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, "tools", "git"), script)
	t.Setenv("PATH", filepath.Join(r.Dir, "tools")+string(os.PathListSeparator)+os.Getenv("PATH"))

	if _, err := git.Open(gittest.Ctx, r.Dir, gittest.TempDir(t)); err == nil {
		t.Error("the repository was opened using a git found inside it")
	}

	gittest.AssertNeverRan(t, path, "a program named git inside the repository")
}

func TestOpen_FindsTheRootFromASubdirectory(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("deep/inside/file.txt", "x")

	repo, err := git.Open(gittest.Ctx, filepath.Join(r.Dir, "deep", "inside"), gittest.TempDir(t))
	if err != nil {
		t.Fatal(err)
	}
	if repo.Root != r.Dir {
		t.Errorf("Root = %q, want %q", repo.Root, r.Dir)
	}
}

func TestOpen_OutsideARepositoryFails(t *testing.T) {
	gittest.Isolate(t)
	_, err := git.Open(gittest.Ctx, gittest.TempDir(t), gittest.TempDir(t))
	if !errors.Is(err, git.ErrNotARepo) {
		t.Errorf("err = %v, want ErrNotARepo", err)
	}
}

func TestOpen_DataFolderIsPrivateAndKeyedByCheckout(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a\n")
	r.Commit("first")
	dataRoot := gittest.TempDir(t)
	repo, err := git.Open(gittest.Ctx, r.Dir, dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Snapshot(gittest.Ctx); err != nil {
		t.Fatal(err)
	}

	if filepath.Dir(repo.DataDir()) != filepath.Join(dataRoot, "repos") || len(filepath.Base(repo.DataDir())) != 16 {
		t.Errorf("dataDir = %q, want <data>/repos/<16 hex characters>", repo.DataDir())
	}
	info, err := os.Stat(repo.DataDir())
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Errorf("data folder mode = %v, want 0700: snapshots hold your file contents", info.Mode().Perm())
	}
}
