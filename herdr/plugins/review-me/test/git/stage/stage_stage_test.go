package stage_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Stage_StagesTheNamedFilesAndNoOthers(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("new.txt", "new\n")
	r.Write("other.txt", "left alone\n")

	if refused := gittest.Stage(t, repo, "edited.txt", "new.txt"); len(refused) != 0 {
		t.Errorf("refused %+v, want nothing refused", refused)
	}

	gittest.WantListing(t, repo, "staged M edited.txt", "staged A new.txt", "? other.txt")
}

func TestRepo_Stage_RecordsADeletion(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Remove("edited.txt")

	gittest.Stage(t, repo, "edited.txt")

	gittest.WantListing(t, repo, "staged D edited.txt")
}

// A file name is never a pattern, an option or a list of names.
func TestRepo_Stage_TakesFileNamesLiterally(t *testing.T) {
	r, repo := gittest.Stageable(t)
	odd := []string{"-dash.txt", "star*.txt", "with space.txt", "line\nbreak.txt", ":(top)magic.txt", "--all"}
	for _, name := range odd {
		r.Write(name, "content\n")
	}
	r.Write("starX.txt", "would match star*.txt as a pattern\n")

	gittest.Stage(t, repo, odd...)
	if got := git.SplitNUL([]byte(r.Git("diff", "--cached", "--name-only", "-z"))); len(got) != len(odd) {
		t.Fatalf("staged %q, want exactly the %d odd names", got, len(odd))
	}
	if staged := r.Git("diff", "--cached", "--name-only", "--", "starX.txt", "kept.txt"); staged != "" {
		t.Errorf("a name was read as a pattern or an option: %q was staged too", staged)
	}

	gittest.Unstage(t, repo, "star*.txt", "--all")
	left := r.Git("diff", "--cached", "--name-only", "-z")
	if strings.Contains(left, "star*.txt") || strings.Contains(left, "--all") || !strings.Contains(left, "-dash.txt") {
		t.Errorf("after unstaging two of them, staged = %q", left)
	}
}

// The one thing the plugin writes in a repository is git's index, and the
// content of what is staged as new objects. The files themselves are not
// touched, nor is anything else under .git.
func TestRepo_Stage_WritesOnlyTheIndexAndNewObjects(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("new.txt", "new\n")
	past := time.Now().Add(-48 * time.Hour)
	for _, name := range []string{"edited.txt", "new.txt", "kept.txt"} {
		if err := os.Chtimes(filepath.Join(r.Dir, name), past, past); err != nil {
			t.Fatal(err)
		}
	}
	r.Age()
	before := r.State()
	times := func() string {
		var out []string
		for _, name := range []string{"edited.txt", "new.txt", "kept.txt"} {
			info, err := os.Stat(filepath.Join(r.Dir, name))
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, info.ModTime().Format(time.RFC3339Nano))
		}
		return strings.Join(out, " ")
	}
	timesBefore := times()

	gittest.Stage(t, repo, "edited.txt", "new.txt")
	gittest.Unstage(t, repo, "new.txt")

	after := r.State()
	objects := filepath.Join(".git", "objects") + string(filepath.Separator)
	for path, now := range after {
		was, existed := before[path]
		switch {
		case path == filepath.Join(".git", "index"):
		case !existed && strings.HasPrefix(path, objects):
		case !existed:
			t.Errorf("staging created %s", path)
		case now != was:
			t.Errorf("staging modified %s", path)
		}
	}
	for path := range before {
		if _, still := after[path]; !still {
			t.Errorf("staging removed %s", path)
		}
	}
	if got := times(); got != timesBefore {
		t.Errorf("a file of the working tree was touched: times %s, were %s", got, timesBefore)
	}
}

func TestRepo_Stage_AndUnstageWorkBeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("first.txt", "content\n")
	repo := r.Open()
	repo.AllowStaging()

	gittest.Stage(t, repo, "first.txt")
	gittest.WantListing(t, repo, "staged A first.txt")

	gittest.Unstage(t, repo, "first.txt")
	gittest.WantListing(t, repo, "? first.txt")
}

// Between the look at the attributes and the staging itself, an agent can
// edit .gitattributes. git is told that every configured filter is required
// and has no command, so at the moment it would store such a file it stops
// instead: nothing of that key press is staged, and the file's content is
// never written.
func TestRepo_Stage_AFilterThatAppearsWhileStagingStopsGitItself(t *testing.T) {
	r, repo := gittest.Stageable(t)
	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-filter")
	gittest.WriteScript(t, program, script)
	r.Git("config", "filter.crypt.clean", program)
	r.Write("key.secret", "plain text password\n")
	r.Write("notes.txt", "ordinary\n")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	git.BeforeWrite = func() { r.Write(".gitattributes", "*.secret filter=crypt\n") }
	t.Cleanup(func() { git.BeforeWrite = func() {} })

	_, err := repo.Stage(gittest.Ctx, []string{"notes.txt", "key.secret"})

	if err == nil || !strings.Contains(err.Error(), "crypt") {
		t.Errorf("err = %v, want git's refusal naming the filter", err)
	}
	gittest.AssertNeverRan(t, path, "a filter program")
	gittest.WantListing(t, repo, "? .gitattributes", "? key.secret", "? notes.txt")
	raw := r.Git("hash-object", "--no-filters", "key.secret")
	if out, err := gittest.RunGit(r.Dir, "cat-file", "-e", raw); err == nil {
		t.Errorf("the unfiltered content of key.secret was written to the object store %s", out)
	}
}

// One key press is all or nothing. git add could stage part of what it was
// given and then report failure, which the pane took for "nothing staged".
func TestRepo_Stage_WhenOneFileCannotBeStagedNoneOfThatKeyPressIs(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("new.txt", "new\n")
	r.Write("turns-into-a-folder", "a file when it was listed\n")
	git.BeforeWrite = func() {
		r.Remove("turns-into-a-folder")
		r.Write("turns-into-a-folder/inside.txt", "x\n")
	}
	t.Cleanup(func() { git.BeforeWrite = func() {} })

	_, err := repo.Stage(gittest.Ctx, []string{"edited.txt", "turns-into-a-folder", "new.txt"})

	if err == nil {
		t.Fatal("Stage reported success")
	}
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "" {
		t.Errorf("part of the key press was staged: %q", staged)
	}
}

// git runs the post-index-change hook whenever the index is written. Hooks
// are switched off on every call the plugin makes, this one included.
func TestRepo_Stage_DoesNotRunHooks(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	path, script := gittest.Marker(t)
	for _, hook := range []string{"post-index-change", "pre-commit", "reference-transaction"} {
		gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", hook), script)
	}

	gittest.Stage(t, repo, "edited.txt")
	gittest.Unstage(t, repo, "edited.txt")

	gittest.AssertNeverRan(t, path, "a hook")
}

// Another git, yours or the agent's, may be writing the index at the same
// moment. Then nothing is staged, the error says why, and the other git's
// lock is left alone. (The file's content may already have been stored as an
// object by then; nothing refers to it.)
func TestRepo_Stage_FailsCleanlyWhileTheIndexIsLocked(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	lock := filepath.Join(r.Dir, ".git", "index.lock")
	if err := os.WriteFile(lock, []byte("another git's lock"), 0o644); err != nil {
		t.Fatal(err)
	}
	before := r.State()

	_, err := repo.Stage(gittest.Ctx, []string{"edited.txt"})

	if err == nil || !strings.Contains(err.Error(), "index.lock") {
		t.Errorf("err = %v, want one that names index.lock", err)
	}
	objects := filepath.Join(".git", "objects") + string(filepath.Separator)
	after := r.State()
	for path, now := range after {
		if was, existed := before[path]; (!existed && !strings.HasPrefix(path, objects)) || (existed && now != was) {
			t.Errorf("the repository changed: %s", path)
		}
	}
	if content, err := os.ReadFile(lock); err != nil || string(content) != "another git's lock" {
		t.Errorf("the other git's lock was touched: %q, %v", content, err)
	}
}

// Seen in a live check. A tracked file "conf" was deleted and a folder
// "conf/" made in its place. Its deletion is staged like any other, and
// nothing in the folder comes with it.
func TestRepo_Stage_TheDeletionOfAFileReplacedByAFolderIsStaged(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("conf", "was a file\n")
	r.Commit("first")
	r.Remove("conf")
	r.Write("conf/prod.key", "a secret\n")
	repo := r.Open()

	if refused := gittest.Stage(t, repo, "conf"); len(refused) != 0 {
		t.Errorf("refused %+v, want the deletion staged", refused)
	}

	if got := r.Git("diff", "--cached", "--name-status"); got != "D\tconf" {
		t.Errorf("staged:\n%s\nwant only the deletion of conf", got)
	}
}
