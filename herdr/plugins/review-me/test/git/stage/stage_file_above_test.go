package stage_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// A file inside the folder cannot be staged while the index still records
// "conf" as a file; git refuses with a message about files and directories.
// The pane says what to do instead.
func TestTree_FileAbove_AFileInsideWhatTheIndexHoldsAsAFileIsRefusedWithAReason(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("conf", "was a file\n")
	r.Write("other.txt", "one\n")
	r.Commit("first")
	r.Remove("conf")
	r.Write("conf/prod.key", "a secret\n")
	r.Write("other.txt", "two\n")
	repo := r.Open()

	refused := gittest.Stage(t, repo, "conf/prod.key", "other.txt")

	if len(refused) != 1 || refused[0].Path != "conf/prod.key" || !strings.Contains(refused[0].Reason, "deletion of conf first") {
		t.Errorf("refused = %+v, want conf/prod.key refused, saying to stage the deletion of conf first", refused)
	}
	if got := r.Git("diff", "--cached", "--name-only"); got != "other.txt" {
		t.Errorf("staged %q, want only other.txt", got)
	}
}

// The other way round: a folder "lib/" replaced by a file "lib". The files
// that were in the folder are deleted and can be staged as deleted; the new
// file waits until they are.
func TestTree_FileAbove_AFileThatReplacedAFolderWaitsForTheFolderToBeStagedAway(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("lib/a.txt", "a\n")
	r.Commit("first")
	r.Remove("lib/a.txt")
	if err := os.Remove(filepath.Join(r.Dir, "lib")); err != nil {
		t.Fatal(err)
	}
	r.Write("lib", "now a file\n")
	repo := r.Open()

	refused := gittest.Stage(t, repo, "lib")
	if len(refused) != 1 || !strings.Contains(refused[0].Reason, "lib/") {
		t.Errorf("refused = %+v, want lib refused until what is in lib/ is staged away", refused)
	}

	if refused := gittest.Stage(t, repo, "lib/a.txt"); len(refused) != 0 {
		t.Errorf("staging the deletion of lib/a.txt refused %+v", refused)
	}
	if refused := gittest.Stage(t, repo, "lib"); len(refused) != 0 {
		t.Errorf("then staging lib refused %+v", refused)
	}
	if got := r.Git("diff", "--cached", "--name-status"); got != "A\tlib\nD\tlib/a.txt" {
		t.Errorf("staged:\n%s", got)
	}
}
