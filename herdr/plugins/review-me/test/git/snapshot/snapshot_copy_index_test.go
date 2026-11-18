package snapshot_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_CopyIndex_AnIndexThatIsASymlinkIsNotRead(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	outside := filepath.Join(gittest.TempDir(t), "outside")
	if err := os.WriteFile(outside, []byte("SECRET CONTENT OUTSIDE THE REPOSITORY"), 0o600); err != nil {
		t.Fatal(err)
	}
	index := filepath.Join(r.Dir, ".git", "index")
	if err := os.Remove(index); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, index); err != nil {
		t.Fatal(err)
	}
	repo := r.Open()

	if _, err := repo.Snapshot(gittest.Ctx); err == nil {
		t.Error("Snapshot succeeded with an index that is a symlink")
	}

	filepath.WalkDir(repo.DataDir(), func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if content, _ := os.ReadFile(path); strings.Contains(string(content), "SECRET CONTENT") {
			t.Errorf("the file the symlink points to was copied to %s", path)
		}
		return nil
	})
}
