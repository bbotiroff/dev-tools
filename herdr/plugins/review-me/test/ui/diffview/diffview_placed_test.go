package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_Placed_ACommentWhoseLinesLeftTheDiffIsStillShown(t *testing.T) {
	m, store, src := uitest.Reviewing(t)
	uitest.Press(m, "]", "]", "c") // new line 21, in the second hunk
	uitest.Press(m, "still relevant?", "enter")

	// The second hunk is gone: the agent reverted that part.
	src.Patches["a.go"] = strings.SplitN(src.Patches["a.go"], "@@ -20,3", 2)[0]
	uitest.Press(m, "r")

	uitest.WantDrawn(t, m, uitest.Medium, "still relevant?", "outdated")
	if len(store.All()) != 1 {
		t.Error("the comment was dropped")
	}
}
