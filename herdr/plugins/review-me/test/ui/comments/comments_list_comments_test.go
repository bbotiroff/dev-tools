package comments_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_ListComments_LListsEveryCommentAndEnterGoesToIt(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "]", "]", "c") // a.go's second change, new line 21
	uitest.Press(m, "about added", "enter")
	uitest.Press(m, "f", "j", "c") // new.txt, line 2
	uitest.Press(m, "about the second line", "enter")
	uitest.Press(m, "esc", "home") // back to the list, first file

	uitest.Press(m, "l")
	uitest.WantDrawn(t, m, uitest.Medium, "a.go:21", "about added", "new.txt:2", "about the second line")

	uitest.Press(m, "down", "enter")
	if got := uitest.CursorText(m); got != "brand new second line" {
		t.Errorf("after choosing the second comment the cursor is on %q", got)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "+brand new second line", "about the second line")
}
