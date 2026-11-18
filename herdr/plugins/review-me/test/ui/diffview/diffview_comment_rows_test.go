package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_CommentRows_ALongCommentWrapsInsteadOfBeingCut(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, strings.Repeat("word ", 30)+"THE_END", "enter")

	uitest.WantDrawn(t, m, uitest.Medium, "THE_END")
}
