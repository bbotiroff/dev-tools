package comments_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Selection_CanBeMadeUpwards(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "j", "j", "j", "j", "v", "k", "c")
	uitest.Press(m, "x", "enter")

	if got := uitest.Only(t, store); got.Start != 3 || got.End != 4 {
		t.Errorf("comment is on %d-%d, want 3-4", got.Start, got.End)
	}
}
