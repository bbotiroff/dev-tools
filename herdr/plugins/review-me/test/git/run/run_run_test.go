package run_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Run_HooksInTheRepositoryNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "two\n")
	r.Write("new.txt", "new\n")
	path, script := gittest.Marker(t)
	for _, hook := range []string{"post-index-change", "pre-commit", "post-checkout", "reference-transaction", "pre-auto-gc", "fsmonitor-watchman"} {
		gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", hook), script)
	}

	gittest.UseEverything(t, r)

	gittest.AssertNeverRan(t, path, "a hook in .git/hooks")
}

// With core.hooksPath pointing into the working tree, as husky sets it up, a
// hook is a tracked file: something an agent can write without ever being
// allowed to run a command.
func TestRepo_Run_HooksFromAConfiguredHooksPathNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	path, script := gittest.Marker(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".husky", "post-index-change"), script)
	r.Git("config", "core.hooksPath", ".husky")
	r.Commit("first")
	r.Write("a.txt", "two\n")
	// The fixture's own git commands above ran the hook; start from a clean slate.
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	gittest.UseEverything(t, r)

	gittest.AssertNeverRan(t, path, "a hook from core.hooksPath")
}

func TestRepo_Run_SignatureProgramsNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	// A commit that claims to be signed, so that showing signatures has something to verify.
	tree := r.Git("rev-parse", "HEAD^{tree}")
	parent := r.Git("rev-parse", "HEAD")
	commit := "tree " + tree + "\nparent " + parent + "\n" +
		"author T <t@example.com> 1700000000 +0000\ncommitter T <t@example.com> 1700000000 +0000\n" +
		"gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nsigned\n"
	object := filepath.Join(gittest.TempDir(t), "commit")
	if err := os.WriteFile(object, []byte(commit), 0o600); err != nil {
		t.Fatal(err)
	}
	signed := r.Git("hash-object", "-t", "commit", "-w", object)
	r.Git("update-ref", "HEAD", signed)

	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-gpg")
	gittest.WriteScript(t, program, script)
	r.Git("config", "log.showSignature", "true")
	r.Git("config", "gpg.program", program)

	gittest.UseEverything(t, r)

	gittest.AssertNeverRan(t, path, "the program configured as gpg.program")
}
