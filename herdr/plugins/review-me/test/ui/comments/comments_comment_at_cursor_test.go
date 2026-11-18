package comments_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Two comments can cover the same line. After going to one of them, e and d
// must act on that one, not on whichever happens to come first.
func TestModel_CommentAtCursor_EditActsOnTheCommentThatWasJumpedTo(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "on line one", "enter")
	uitest.Press(m, "v", "j", "c")
	uitest.Press(m, "on lines one and two", "enter")

	uitest.Press(m, "l", "down", "enter", "e")
	uitest.Press(m, " EDITED", "enter")

	for _, c := range store.All() {
		edited := strings.HasSuffix(c.Text, " EDITED")
		if want := c.Start != c.End; edited != want {
			t.Errorf("comment %q (lines %d-%d): edited = %v, want %v", c.Text, c.Start, c.End, edited, want)
		}
	}
}
