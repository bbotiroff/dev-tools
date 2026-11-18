package run_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// Found by an independent review. For a submodule whose files changed, git
// starts a second git inside it, and that one reads the submodule's own
// configuration, which the plugin had never looked at. A filter, an external
// diff or a text conversion named only there was run, from the turn hook
// too, with nobody watching.
func TestDiffCommand_ProgramsNamedByASubmodulesOwnConfigNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("top.txt", "top\n")
	sub := filepath.Join(r.Dir, "sub")
	inSub := func(args ...string) {
		t.Helper()
		full := append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"}, args...)
		if out, err := gittest.RunGit(sub, full...); err != nil {
			t.Fatalf("git %v in the submodule: %v\n%s", args, err, out)
		}
	}
	if out, err := gittest.RunGit(r.Dir, "init", "-q", "-b", "main", sub); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	r.Write("sub/s.txt", "aaaa\n")
	inSub("add", "-A")
	inSub("commit", "-q", "-m", "sub")
	r.Commit("first") // records sub as a submodule

	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-program")
	gittest.WriteScript(t, program, script)
	for _, key := range []string{"filter.x.clean", "filter.x.smudge", "diff.external", "diff.d.textconv"} {
		inSub("config", key, program)
	}
	r.Git("config", "diff.submodule", "diff") // makes git show a submodule's change as a diff of its files
	r.Write("sub/.gitattributes", "* filter=x diff=d\n")
	r.Write("sub/s.txt", "bbbb\n") // changed, and the same size
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	gittest.UseEverything(t, r)
	gittest.AssertNeverRan(t, path, "a program named in the submodule's configuration")

	// And with a new commit in the submodule, which is listed and has a diff.
	inSub("-c", "filter.x.clean=", "-c", "filter.x.smudge=", "add", "s.txt")
	inSub("-c", "filter.x.clean=", "-c", "filter.x.smudge=", "commit", "-q", "-m", "more")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	gittest.UseEverything(t, r)
	gittest.AssertNeverRan(t, path, "a program named in the submodule's configuration")

	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "M sub")
}
