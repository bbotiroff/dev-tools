package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Seen live: in a tall pane with a short diff, the box opened at the very
// bottom of the pane, far from the line being commented on.
func TestModel_DiffLines_TheEditorOpensRightBelowTheDiffNotAtTheBottomOfThePane(t *testing.T) {
	m, _, _ := uitest.Reviewing(t) // 40 rows; a.go's diff needs 12
	uitest.Press(m, "c")

	rows := uitest.Drawn(m, uitest.Medium)
	last, box := -1, -1
	for i, row := range rows {
		if strings.Contains(row, "23") && strings.HasSuffix(strings.TrimRight(row, " "), "}") {
			last = i
		}
		if strings.Contains(row, "Comment on a.go") {
			box = i
		}
	}
	if last < 0 || box != last+1 {
		t.Errorf("last diff row %d, editor at row %d; want the editor on the next row:\n%s", last, box, strings.Join(rows, "\n"))
	}
}

func TestModel_DiffLines_InALongDiffTheEditorStillFitsAndTheCursorLineStaysVisible(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	m.Update(tty.Resize{Width: uitest.Medium, Height: 12}) // 8 body rows for a 12-row diff
	uitest.Press(m, "end", "c")

	uitest.WantDrawn(t, m, uitest.Medium, "Comment on a.go", "}")
	if rows := m.View(); len(rows) != 12 {
		t.Errorf("view has %d rows, want 12", len(rows))
	}
}
