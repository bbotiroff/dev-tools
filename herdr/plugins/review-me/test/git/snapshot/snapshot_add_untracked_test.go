package snapshot_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_AddUntracked_AnUnreadableNewFileDoesNotFailTheSnapshot(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can read anything")
	}
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	r.Write("readable.txt", "ok\n")
	r.Write("locked.txt", "no\n")
	if err := os.Chmod(filepath.Join(r.Dir, "locked.txt"), 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(filepath.Join(r.Dir, "locked.txt"), 0o644)
	repo := r.Open()

	tree, err := repo.Snapshot(gittest.Ctx)
	if err != nil {
		t.Fatalf("one unreadable file failed the whole snapshot: %v", err)
	}
	if got := strings.Join(treeFiles(r, repo, tree), " "); got != "readable.txt" {
		t.Errorf("snapshot holds %q, want only the readable file", got)
	}
}

func TestRepo_AddUntracked_StopsAddingNewFilesAtATotalSize(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	old := git.MaxUntrackedTotal
	git.MaxUntrackedTotal = 1000
	defer func() { git.MaxUntrackedTotal = old }()
	for _, name := range []string{"a.txt", "b.txt", "c.txt", "d.txt"} {
		r.Write(name, strings.Repeat("x", 400))
	}
	repo := r.Open()

	tree, err := repo.Snapshot(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(treeFiles(r, repo, tree), " "); got != "a.txt b.txt" {
		t.Errorf("snapshot holds %q, want the first two files (800 of 1000 bytes)", got)
	}
}
