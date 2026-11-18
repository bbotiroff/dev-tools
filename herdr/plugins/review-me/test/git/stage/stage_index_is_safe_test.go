package stage_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// git writes a new index by creating index.lock and renaming it into place.
// Through an index that is a symbolic link, that writes a file wherever the
// link points.
func TestRepo_IndexIsSafe_StagingThroughAnIndexThatIsASymlinkIsRefused(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("new.txt", "new\n")
	r.Git("add", "kept.txt")
	elsewhere := filepath.Join(gittest.TempDir(t), "elsewhere")
	index := filepath.Join(r.Dir, ".git", "index")
	if err := os.Remove(index); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, index); err != nil {
		t.Fatal(err)
	}

	if _, err := repo.Stage(gittest.Ctx, []string{"new.txt"}); err == nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Errorf("Stage: err = %v, want a refusal that names the symbolic link", err)
	}
	if _, err := repo.Unstage(gittest.Ctx, []string{"kept.txt"}); err == nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Errorf("Unstage: err = %v, want a refusal that names the symbolic link", err)
	}
	if _, err := os.Lstat(elsewhere); err == nil {
		t.Errorf("a file was written where the link points: %s", elsewhere)
	}
	if _, err := os.Lstat(elsewhere + ".lock"); err == nil {
		t.Error("a lock file was left where the link points")
	}
}
