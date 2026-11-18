package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Sync_TwoEntriesWithTheSamePathEachShowTheirOwnDiff(t *testing.T) {
	src := uitest.NewSource()
	// What `git rm --cached a.txt` leaves: the file deleted from the index and present, untracked.
	src.ChangeLists[git.Uncommitted] = []git.Change{{Status: 'D', Path: "a.txt"}, {Status: '?', Path: "a.txt"}}
	src.PatchesByStatus = map[string]string{
		"D a.txt": "@@ -1 +0,0 @@\n-the tracked version\n",
		"? a.txt": "@@ -0,0 +1 @@\n+the untracked version\n",
	}
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "-the tracked version")
	uitest.Press(m, "j")
	uitest.WantDrawn(t, m, uitest.Wide, "+the untracked version")
	uitest.WantNotDrawn(t, m, uitest.Wide, "-the tracked version")
}

func TestModel_Sync_MovingInTheListShowsThatFilesDiff(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Wide)

	uitest.Press(m, "j")

	uitest.WantDrawn(t, m, uitest.Wide, "+brand new first line", "+brand new second line")
	uitest.WantNotDrawn(t, m, uitest.Wide, "func renewed()")
}

func TestModel_Sync_ADiffIsFetchedOnceUntilRefresh(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Sized(src, uitest.Wide)
	uitest.Press(m, "j", "k", "j", "k")

	count := func(path string) (n int) {
		for _, asked := range src.DiffAsked {
			if asked == path {
				n++
			}
		}
		return n
	}
	if count("a.go") != 1 || count("new.txt") != 1 {
		t.Errorf("diffs were fetched %v, want each file once", src.DiffAsked)
	}
	uitest.Press(m, "r")
	if count("a.go") != 2 {
		t.Errorf("after a refresh a.go was fetched %d times, want 2", count("a.go"))
	}
}

func TestModel_Sync_ANarrowListDoesNotFetchDiffsNobodyLooksAt(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "j", "j")

	if len(src.DiffAsked) != 0 {
		t.Errorf("diffs fetched while only the list is visible: %v", src.DiffAsked)
	}
}

func TestModel_Sync_AFileInBothSectionsShowsEachPartsOwnDiff(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go", Staged: true})
	src.StagedPatches = map[string]string{"main.go": "@@ -1,1 +1,1 @@\n-old line\n+the part that is staged\n"}
	m := uitest.Sized(src, uitest.Wide)

	uitest.GoToRow(t, m, "staged main.go")
	uitest.WantDrawn(t, m, uitest.Wide, "+the part that is staged")
	uitest.GoToRow(t, m, "main.go")
	uitest.WantDrawn(t, m, uitest.Wide, "+new line of main.go")
	uitest.WantNotDrawn(t, m, uitest.Wide, "the part that is staged")
}

// Only the letter changed. The repository is still asked about the file as
// an untracked one: that is what makes git read it instead of comparing it.
func TestModel_Sync_AnUntrackedFileIsStillAskedForAsUntracked(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{{Status: '?', Path: "untracked.go"}}
	src.PatchesByStatus = map[string]string{"? untracked.go": "@@ -0,0 +1 @@\n+read from the file itself\n"}
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "+read from the file itself")
}

func TestModel_Sync_OpensOnTheFirstChange(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "enter")
	if got := uitest.CursorText(m); got != "func old() int { return 1 }" {
		t.Errorf("a.go opened on %q, want its first changed line", got)
	}

	src.Patches["a.go"] = uitest.WholePatch(300, map[int]string{150: "changed"})
	m = uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "enter")
	if got := uitest.CursorText(m); got != "line 150" {
		t.Errorf("a whole file opened on %q, want line 150, its first change", got)
	}
}
