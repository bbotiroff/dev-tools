package comments_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_SelectedLines_ARangeAcrossTwoHunksIsRefused(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "v", "]", "]", "c") // from line 1 to the second hunk's change

	if m.Editor != nil {
		t.Error("an editor opened for a range that spans two hunks")
	}
	uitest.WantDrawn(t, m, uitest.Medium, "one hunk")
	if len(store.All()) != 0 {
		t.Error("a comment was created")
	}
}
