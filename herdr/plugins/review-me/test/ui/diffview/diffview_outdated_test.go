package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_Outdated_ACommentWhoseLineChangedIsMarkedOutdated(t *testing.T) {
	m, store, src := uitest.Reviewing(t)
	uitest.Press(m, "j", "j", "j", "c")
	uitest.Press(m, "rename this", "enter")
	uitest.WantNotDrawn(t, m, uitest.Medium, "outdated")

	src.Patches["a.go"] = strings.Replace(src.Patches["a.go"], "func renewed()", "func renamedAgain()", 1)
	uitest.Press(m, "r")

	uitest.WantDrawn(t, m, uitest.Medium, "rename this", "outdated")
	if len(store.All()) != 1 {
		t.Error("an outdated comment was dropped")
	}
}

func TestFileDiff_Outdated_ACommentIsNotOutdatedJustBecauseItsLineIsNowContext(t *testing.T) {
	m, _, src := uitest.Reviewing(t)
	uitest.Press(m, "j", "j", "j", "c") // "+func renewed() int { return 2 }", new line 3
	uitest.Press(m, "rename this", "enter")

	// Another scope, or a later commit: the same line, unchanged, shown as context.
	src.Patches["a.go"] = "@@ -1,4 +1,5 @@\n package a\n \n func renewed() int { return 2 }\n+// a new line below it\n // end of first hunk\n"
	uitest.Press(m, "r")

	uitest.WantDrawn(t, m, uitest.Medium, "rename this")
	uitest.WantNotDrawn(t, m, uitest.Medium, "outdated")
}
