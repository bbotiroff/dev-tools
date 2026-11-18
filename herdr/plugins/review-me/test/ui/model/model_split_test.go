package model_test

import (
	"regexp"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Seen live: a new file in a wide pane was drawn beside an empty half, the
// old version it never had.
func TestModel_Split_ANewFileIsShownFullWidthNotBesideAnEmptyHalf(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Huge)
	uitest.Press(m, "j") // new.txt: every line is added

	for _, view := range []string{"auto", "unified", "split"} {
		row := uitest.RowWith(t, m, uitest.Huge, "brand new first line")
		// Straight after the list: the line's number, its sign, its text.
		if !regexp.MustCompile(`│1 \+brand new first line`).MatchString(row) {
			t.Errorf("%s view: the new file does not start at the left edge of the diff area: %q", view, row)
		}
		if strings.Count(row, "│") != 1 {
			t.Errorf("%s view: the new file is drawn in two halves: %q", view, row)
		}
		uitest.Press(m, "|")
	}
}

func TestModel_Split_ADeletedFileIsShownFullWidthToo(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["gone.go"] = "@@ -1,2 +0,0 @@\n-package gone\n-// nothing left\n"
	m := uitest.Sized(src, uitest.Huge)
	uitest.Press(m, "t") // the last-turn scope lists gone.go, deleted

	row := uitest.RowWith(t, m, uitest.Huge, "package gone")
	if !regexp.MustCompile(`│1 -package gone`).MatchString(row) || strings.Count(row, "│") != 1 {
		t.Errorf("the deleted file is not drawn full width: %q", row)
	}
}
