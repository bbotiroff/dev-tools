package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_Rows_ACommentIsDrawnDirectlyUnderItsLastLine(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "j", "j", "j", "c")
	uitest.Press(m, "HERE", "enter")

	rows := uitest.Drawn(m, uitest.Medium)
	line, comment, next := -1, -1, -1
	for i, row := range rows {
		switch {
		case strings.Contains(row, "+func renewed()"):
			line = i
		case strings.Contains(row, "HERE"):
			comment = i
		case strings.Contains(row, "// end of first hunk"):
			next = i
		}
	}
	if !(line >= 0 && line < comment && comment < next) {
		t.Errorf("rows: line %d, comment %d, following line %d; want the comment between them:\n%s",
			line, comment, next, strings.Join(rows, "\n"))
	}
}

func TestFileDiff_Rows_AWholeFileHasNoHunkHeader(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = uitest.WholePatch(5, map[int]string{3: "line three, edited"})
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, " line 1", "-line 3", "+line three, edited", " line 5")
	uitest.WantNotDrawn(t, m, uitest.Wide, "@@")
}

func TestFileDiff_Rows_AHeaderMarksOnlyWhereLinesAreSkipped(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Sized(src, uitest.Wide)

	// a.go's first hunk starts at line 1, so nothing is skipped above it.
	uitest.WantNotDrawn(t, m, uitest.Wide, "@@ -1,4 +1,4 @@")
	uitest.WantDrawn(t, m, uitest.Wide, "@@ -20,3 +20,4 @@ func later() {")

	src.Patches["a.go"] = "@@ -5,3 +5,3 @@\n line 5\n-line 6\n+line six\n line 7\n"
	uitest.Press(m, "r")
	uitest.WantDrawn(t, m, uitest.Wide, "@@ -5,3 +5,3 @@")
}
