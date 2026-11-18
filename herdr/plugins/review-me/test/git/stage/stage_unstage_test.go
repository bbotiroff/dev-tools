package stage_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Unstage_TakesAFileOutOfTheIndexAndLeavesTheFileAlone(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("new.txt", "new\n")
	r.Git("add", "edited.txt", "new.txt")

	gittest.Unstage(t, repo, "edited.txt", "new.txt")

	gittest.WantListing(t, repo, "M edited.txt", "? new.txt")
	for name, want := range map[string]string{"edited.txt": "ONE\ntwo\n", "new.txt": "new\n"} {
		if got, err := os.ReadFile(filepath.Join(r.Dir, name)); err != nil || string(got) != want {
			t.Errorf("%s is now %q (%v), want it left as it was", name, got, err)
		}
	}
}

// The same for unstaging: taking the staged deletion of "conf" back must not
// also take back what is staged inside the folder "conf".
func TestRepo_Unstage_ANameDoesNotUnstageWhatIsInAFolderOfThatName(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("conf", "was a file\n")
	r.Commit("first")
	r.Remove("conf")
	r.Write("conf/a.txt", "staged like this\n")
	r.Git("add", "-A")
	r.Write("conf/a.txt", "and edited since\n")
	repo := r.Open()
	repo.AllowStaging()
	before := r.Git("ls-files", "-s")

	refused := gittest.Unstage(t, repo, "conf")

	if len(refused) != 1 {
		t.Errorf("refused = %+v, want the name refused", refused)
	}
	if after := r.Git("ls-files", "-s"); after != before {
		t.Errorf("the index changed:\n%s\nwas:\n%s", after, before)
	}
}

// "git mv" stages two things: the new name, and the old one's removal.
// Unstaging the entry takes both back.
func TestRepo_Unstage_ARenameTakesBothNamesBack(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Git("mv", "edited.txt", "renamed.txt")
	gittest.WantListing(t, repo, "staged R renamed.txt")

	gittest.Unstage(t, repo, "renamed.txt", "edited.txt")

	gittest.WantListing(t, repo, "D edited.txt", "? renamed.txt")
}
