package diff_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_UntrackedPatch_ShowsAnUntrackedFileAsAllNew(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	r.Write("new.txt", "alpha\nbeta\n")
	r.Write("no-newline.txt", "last line has no break")
	r.Write("empty.txt", "")
	repo := r.Open()

	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, "new.txt"), "@@ -0,0 +1,2 @@", "+alpha", "+beta")
	wantLines(t, patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, "no-newline.txt"),
		"@@ -0,0 +1,1 @@", "+last line has no break", `\ No newline at end of file`)
	if patch := patchOf(t, repo, git.Scope{Kind: git.Uncommitted}, "empty.txt"); patch != "" {
		t.Errorf("an empty new file has nothing to show, got %q", patch)
	}
}

func TestRepo_UntrackedPatch_AnOversizedNewFileIsRefused(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	r.Write("huge.txt", strings.Repeat("x\n", git.MaxFileBytes/2+1))
	repo := r.Open()
	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, changes[0]); !errors.Is(err, git.ErrTooLarge) {
		t.Errorf("err = %v, want ErrTooLarge", err)
	}
}

// A new symlink is shown as what it is. Its target, which may lie anywhere on
// the machine, is never opened.
func TestRepo_UntrackedPatch_NeverFollowsASymlink(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	outside := filepath.Join(gittest.TempDir(t), "outside.txt")
	if err := os.WriteFile(outside, []byte("SECRET CONTENT\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(r.Dir, "link.txt")); err != nil {
		t.Fatal(err)
	}

	patch := patchOf(t, r.Open(), git.Scope{Kind: git.Uncommitted}, "link.txt")

	wantLines(t, patch, "+"+outside)
	unwantedText(t, patch, "SECRET CONTENT")
}

func TestRepo_UntrackedPatch_RefusesPathsOutsideTheRepository(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	outsideDir := gittest.TempDir(t)
	if err := os.WriteFile(filepath.Join(outsideDir, "secret.txt"), []byte("SECRET CONTENT\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(r.Dir, "linkdir")); err != nil {
		t.Fatal(err)
	}
	repo := r.Open()

	for _, path := range []string{
		"../" + filepath.Base(outsideDir) + "/secret.txt",
		filepath.Join(outsideDir, "secret.txt"),
		"linkdir/secret.txt", // through a symlinked directory
	} {
		patch, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, git.Change{Status: '?', Path: path})
		if err == nil || strings.Contains(string(patch), "SECRET") {
			t.Errorf("Diff(%q) read a file outside the repository: err=%v patch=%q", path, err, patch)
		}
	}
}

// The check that a new file is a regular file inside the repository, and the
// read of that file, must not be two separate looks at the path: something
// could swap a symlink in between them.
func TestRepo_UntrackedPatch_ANewFileSwappedForASymlinkIsNeverFollowed(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	outside := filepath.Join(gittest.TempDir(t), "outside.txt")
	if err := os.WriteFile(outside, []byte("SECRET CONTENT\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(r.Dir, "new.txt")
	spare := filepath.Join(r.Dir, ".spare")
	r.Write("new.txt", "harmless\n")
	repo := r.Open()

	stop := make(chan struct{})
	var swapping sync.WaitGroup
	swapping.Add(1)
	go func() {
		defer swapping.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			os.Symlink(outside, spare)
			os.Rename(spare, target) // now a symlink out of the repository
			os.WriteFile(spare, []byte("harmless\n"), 0o644)
			os.Rename(spare, target) // now a regular file again
		}
	}()

	deadline := time.Now().Add(700 * time.Millisecond)
	for attempts := 0; time.Now().Before(deadline); attempts++ {
		patch, _ := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, git.Change{Status: '?', Path: "new.txt"})
		if strings.Contains(string(patch), "SECRET") {
			close(stop)
			swapping.Wait()
			t.Fatalf("after %d attempts the diff contained the content of a file outside the repository", attempts)
		}
	}
	close(stop)
	swapping.Wait()
}

func TestRepo_UntrackedPatch_ANestedRepositoryIsExplainedNotReportedAsAnError(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Commit("first")
	nested := &gittest.TestRepo{T: t, Dir: filepath.Join(r.Dir, "nested")}
	if err := os.MkdirAll(nested.Dir, 0o755); err != nil {
		t.Fatal(err)
	}
	nested.Git("init", "-q", "-b", "main")
	nested.Write("inner.txt", "x\n")
	nested.Commit("inner")
	repo := r.Open()

	changes, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "? nested/")
	if _, err := repo.Diff(gittest.Ctx, git.Scope{Kind: git.Uncommitted}, changes[0]); !errors.Is(err, git.ErrDirectory) {
		t.Errorf("Diff err = %v, want ErrDirectory", err)
	}
}
