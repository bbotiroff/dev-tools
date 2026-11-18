package stage_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// Staging a conflicted file tells git the conflict is resolved, and
// unstaging it throws away what git knows about the conflict. Neither is
// something to do with one key press on a list.
func TestTree_Refusal_AConflictedFileIsNeitherStagedNorUnstaged(t *testing.T) {
	r, repo := gittest.Conflicted(t)
	before := r.Git("ls-files", "--unmerged")

	if refused := gittest.Stage(t, repo, "both.txt"); len(refused) != 1 || !strings.Contains(refused[0].Reason, "conflict") {
		t.Errorf("stage refused %+v, want the conflicted file refused", refused)
	}
	if refused := gittest.Unstage(t, repo, "both.txt"); len(refused) != 1 || !strings.Contains(refused[0].Reason, "conflict") {
		t.Errorf("unstage refused %+v, want the conflicted file refused", refused)
	}
	if after := r.Git("ls-files", "--unmerged"); after != before || after == "" {
		t.Errorf("git's record of the conflict changed:\n%s\nwas:\n%s", after, before)
	}
}

// Found by an independent review. git add and git reset read a name as a
// pattern, and a name that is a folder covers everything in it. A file was
// deleted and a folder of the same name created: staging the deletion staged
// the folder's files too, a secret among them, past every check, since the
// checks only ever saw the one name.
func TestTree_Refusal_ANameThatIsAFolderIsNeverStagedAsItsContents(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("conf", "was a file\n")
	r.Write(".gitattributes", "*.key filter=crypt\n")
	r.Commit("first")
	r.Git("config", "filter.crypt.clean", "cat")
	r.Remove("conf")
	r.Write("conf/prod.key", "a secret\n")
	r.Write("conf/plain.txt", "not a secret\n")
	r.Write("dir/a.txt", "a\n")
	repo := r.Open()

	for _, name := range []string{"dir", ".", "dir/..", "dir/", "./dir/a.txt", "dir//a.txt"} {
		refused, err := repo.Stage(gittest.Ctx, []string{name})
		if err != nil {
			t.Fatalf("Stage(%q): %v", name, err)
		}
		if len(refused) != 1 {
			t.Errorf("Stage(%q) refused %+v, want it refused", name, refused)
		}
	}
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "" {
		t.Errorf("something was staged through a folder's name: %q", staged)
	}

	// "conf" was a tracked file. Staging it stages that file's deletion, and
	// not one thing that is in the folder now in its place.
	gittest.Stage(t, repo, "conf")
	if staged := r.Git("diff", "--cached", "--name-status"); staged != "D\tconf" {
		t.Errorf("staging conf staged:\n%s\nwant only its deletion", staged)
	}
	raw := r.Git("hash-object", "--no-filters", "conf/prod.key")
	if out, err := gittest.RunGit(r.Dir, "cat-file", "-e", raw); err == nil {
		t.Errorf("the secret was written to the object store %s", out)
	}
}

// withSubmodule is a repository with a submodule "sub" that has a new commit.
func withSubmodule(t *testing.T) (*gittest.TestRepo, *git.Repo) {
	t.Helper()
	r := gittest.NewTestRepo(t)
	r.Write("top.txt", "top\n")
	sub := filepath.Join(r.Dir, "sub")
	for _, args := range [][]string{{"init", "-q", "-b", "main", sub}} {
		if out, err := gittest.RunGit(r.Dir, args...); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
	}
	inSub := func(args ...string) {
		t.Helper()
		full := append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"}, args...)
		if out, err := gittest.RunGit(sub, full...); err != nil {
			t.Fatalf("git %v in the submodule: %v\n%s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(sub, "s.txt"), []byte("aaaa\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	inSub("add", "-A")
	inSub("commit", "-q", "-m", "sub")
	r.Commit("first") // records sub as a submodule
	if err := os.WriteFile(filepath.Join(sub, "s.txt"), []byte("bbbb\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	inSub("add", "-A")
	inSub("commit", "-q", "-m", "more")
	repo := r.Open()
	repo.AllowStaging()
	return r, repo
}

// A submodule is a nested repository that git tracks. It is listed, since a
// moved pointer is a change worth seeing, but one key press neither stages
// nor unstages it.
func TestTree_Refusal_ASubmoduleIsListedButNeitherStagedNorUnstaged(t *testing.T) {
	r, repo := withSubmodule(t)
	gittest.WantListing(t, repo, "M sub")

	if refused := gittest.Stage(t, repo, "sub"); len(refused) != 1 {
		t.Errorf("stage refused %+v, want the submodule refused", refused)
	}
	gittest.WantListing(t, repo, "M sub")

	r.Git("add", "sub")
	before := r.Git("ls-files", "-s")
	if refused := gittest.Unstage(t, repo, "sub"); len(refused) != 1 || !strings.Contains(refused[0].Reason, "submodule") {
		t.Errorf("unstage refused %+v, want the submodule refused", refused)
	}
	if after := r.Git("ls-files", "-s"); after != before {
		t.Errorf("the index changed:\n%s\nwas:\n%s", after, before)
	}
}

func TestTree_Refusal_ANestedRepositoryIsNotStaged(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("vendor/nested/file.txt", "inside\n")
	if out, err := gittest.RunGit(filepath.Join(r.Dir, "vendor", "nested"), "init", "-q"); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	gittest.WantListing(t, repo, "? vendor/nested/")

	refused := gittest.Stage(t, repo, "vendor/nested/")

	if len(refused) != 1 || !strings.Contains(refused[0].Reason, "nested") {
		t.Errorf("refused = %+v, want the nested repository refused", refused)
	}
	gittest.WantListing(t, repo, "? vendor/nested/")
}

func TestTree_Refusal_NamesThatAreNotPathsInTheRepositoryAreRefused(t *testing.T) {
	r, repo := gittest.Stageable(t)
	outside := filepath.Join(gittest.TempDir(t), "outside.txt")
	if err := os.WriteFile(outside, []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r.Write("edited.txt", "ONE\ntwo\n")
	before := r.State()

	for _, name := range []string{"", outside, "../escape.txt", "a/../../escape.txt", "kept.txt\x00edited.txt"} {
		if refused := gittest.Stage(t, repo, name); len(refused) != 1 {
			t.Errorf("Stage(%q) refused %+v, want it refused", name, refused)
		}
		if refused := gittest.Unstage(t, repo, name); len(refused) != 1 {
			t.Errorf("Unstage(%q) refused %+v, want it refused", name, refused)
		}
	}
	r.AssertUntouched(before)
}

// A tracked file replaced by a folder that is a repository of its own: git
// would record it as a submodule. Nothing is staged.
func TestTree_Refusal_ATrackedFileReplacedByARepositoryIsNotStaged(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("conf", "was a file\n")
	r.Commit("first")
	r.Remove("conf")
	r.Write("conf/inside.txt", "x\n")
	if out, err := gittest.RunGit(filepath.Join(r.Dir, "conf"), "init", "-q"); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	repo := r.Open()
	before := r.Git("ls-files", "-s")

	refused := gittest.Stage(t, repo, "conf")

	if len(refused) != 1 || !strings.Contains(refused[0].Reason, "stage it with git") {
		t.Errorf("refused = %+v, want conf refused as a nested repository", refused)
	}
	if after := r.Git("ls-files", "-s"); after != before {
		t.Errorf("the index changed:\n%s\nwas:\n%s", after, before)
	}
}
