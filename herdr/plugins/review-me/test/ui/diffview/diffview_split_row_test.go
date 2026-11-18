package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_SplitRow_AVeryWidePaneShowsOldAndNewSideBySide(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Huge)

	row := uitest.RowWith(t, m, uitest.Huge, "func old()")
	if !strings.Contains(row, "func renewed()") {
		t.Errorf("the replaced and replacing lines are not on one row: %q", row)
	}
}

// Seen live: with a line inserted above an edited one, the old line was
// drawn beside the inserted line, and the edit itself went unmarked.
func TestFileDiff_SplitRow_AnEditedLineIsBesideItsNewVersionWhenALineWasInsertedAboveIt(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{{Status: 'M', Path: "plan.txt"}}
	src.Patches["plan.txt"] = "@@ -1,2 +1,3 @@\n start\n-wait for the reply\n+log the attempt\n+wait for the reply twice\n"
	m := uitest.Sized(src, uitest.Huge)

	if row := uitest.RowWith(t, m, uitest.Huge, "log the attempt"); strings.Contains(row, "wait for the reply") {
		t.Errorf("the inserted line is drawn beside the old line: %q", row)
	}
	if row := uitest.RowWith(t, m, uitest.Huge, "-wait for the reply"); !strings.Contains(row, "+wait for the reply twice") {
		t.Errorf("the old line is not beside its new version: %q", row)
	}
	if got := backgroundOf(t, m, " twice"); got != ui.BgAddedStrong {
		t.Errorf("what was added to the line has background %+v, want the strong green", got)
	}
}
