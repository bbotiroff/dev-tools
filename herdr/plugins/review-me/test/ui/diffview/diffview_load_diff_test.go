package diffview_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestLoadDiff_RefreshKeepsAnUnchangedDiffAndItsColours(t *testing.T) {
	m, _, src := uitest.Reviewing(t)
	uitest.Press(m, "j", "j")
	before, line := m.Shown, m.Line

	uitest.Press(m, "r")
	if m.Shown != before || m.Line != line {
		t.Error("an unchanged diff was parsed and coloured again on refresh")
	}

	src.Patches["a.go"] = strings.Replace(src.Patches["a.go"], "func renewed()", "func different()", 1)
	uitest.Press(m, "r")
	if m.Shown == before {
		t.Error("a changed diff was not reloaded")
	}
	uitest.WantDrawn(t, m, uitest.Medium, "func different()")
}

func TestLoadDiff_FilesThatCannotBeShownSayWhy(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = "diff --git a/a.go b/a.go\nBinary files a/a.go and b/a.go differ\n"
	src.DiffErrs["new.txt"] = git.ErrTooLarge
	src.DiffErrs["renamed.go"] = errors.New("git diff: exit 128: fatal: bad revision")
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "Binary file")
	uitest.Press(m, "j")
	uitest.WantDrawn(t, m, uitest.Wide, "too large")
	uitest.Press(m, "j")
	uitest.WantDrawn(t, m, uitest.Wide, "bad revision")
}

func TestLoadDiff_AnEmptyDiffSaysSo(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = ""
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "Nothing to show")
}

func TestLoadDiff_AFileTooLargeToShowWholeShowsItsChangesAndSaysSo(t *testing.T) {
	src := uitest.NewSource()
	src.WholeErrs = map[string]error{"a.go": git.ErrTooLarge}
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "Too large to show whole", "+func renewed()", "@@ -20,3 +20,4 @@")
}
