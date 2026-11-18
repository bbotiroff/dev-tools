package comments_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_UnsentCounts_TheFileListCountsUnsentComments(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "one", "enter")
	uitest.Press(m, "j", "c")
	uitest.Press(m, "two", "enter")
	m.Update(tty.Resize{Width: uitest.Wide, Height: 40})

	row := uitest.RowWith(t, m, uitest.Wide, "M  a.go")
	list := strings.SplitN(row, "│", 2)[0]
	if !strings.Contains(list, "2") {
		t.Errorf("the list row %q does not show a count of 2", list)
	}
	if other := strings.SplitN(uitest.RowWith(t, m, uitest.Wide, "new.txt"), "│", 2)[0]; strings.ContainsAny(other, "0123456789") {
		t.Errorf("a file without comments shows a count: %q", other)
	}
}
