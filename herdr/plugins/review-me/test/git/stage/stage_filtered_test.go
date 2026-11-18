package stage_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// The plugin never runs a filter program (Git LFS, git-crypt). Staged without
// one, a file that has a filter would be stored as it is on disk: the whole
// file instead of an LFS pointer, a secret in plain text instead of
// encrypted. So such a file is not staged at all, and the others are.
func TestRepo_Filtered_AFileWithAFilterIsNotStagedAndTheOthersAre(t *testing.T) {
	r, repo := gittest.Stageable(t)
	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-filter")
	gittest.WriteScript(t, program, script)
	r.Git("config", "filter.crypt.clean", program)
	r.Git("config", "filter.crypt.smudge", program)
	r.Write(".gitattributes", "*.secret filter=crypt\n")
	r.Write("key.secret", "plain text password\n")
	r.Write("notes.txt", "ordinary\n")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	refused := gittest.Stage(t, repo, "key.secret", "notes.txt")

	if len(refused) != 1 || refused[0].Path != "key.secret" || !strings.Contains(refused[0].Reason, "crypt") {
		t.Errorf("refused = %+v, want key.secret refused for its filter", refused)
	}
	gittest.AssertNeverRan(t, path, "a filter program")
	gittest.WantListing(t, repo, "staged A notes.txt", "? .gitattributes", "? key.secret")
	// And it was never in the index even for a moment: staging a file writes
	// its content into the object store, where the plain text would stay.
	raw := r.Git("hash-object", "--no-filters", "key.secret")
	if out, err := gittest.RunGit(r.Dir, "cat-file", "-e", raw); err == nil {
		t.Errorf("the unfiltered content of key.secret was written to the object store %s", out)
	}
}

// check-attr prints the same text for a driver that is named "unset" as for
// no filter at all, so the look beforehand cannot tell them apart. git's own
// refusal can.
func TestRepo_Filtered_AFilterDriverNamedUnsetIsNotStagedRaw(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Git("config", "filter.unset.clean", "cat")
	r.Git("config", "filter.unspecified.clean", "cat")
	r.Write(".gitattributes", "*.key filter=unset\n*.pem filter=unspecified\n")
	r.Write("prod.key", "a secret\n")
	r.Write("prod.pem", "another secret\n")

	for _, name := range []string{"prod.key", "prod.pem"} {
		if refused, err := repo.Stage(gittest.Ctx, []string{name}); err == nil && len(refused) == 0 {
			t.Errorf("Stage(%q) staged a file that has a filter", name)
		}
		raw := r.Git("hash-object", "--no-filters", name)
		if out, err := gittest.RunGit(r.Dir, "cat-file", "-e", raw); err == nil {
			t.Errorf("the unfiltered content of %s was written to the object store %s", name, out)
		}
	}
}
