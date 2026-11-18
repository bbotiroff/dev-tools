package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_UnifiedRow_ShowsLineNumbersAndSigns(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)
	uitest.Press(m, "enter")

	removed := uitest.RowWith(t, m, uitest.Medium, "func old()")
	added := uitest.RowWith(t, m, uitest.Medium, "func renewed()")
	if !strings.Contains(removed, "3") || !strings.Contains(removed, "-func old()") {
		t.Errorf("removed row = %q, want old line number 3 and a minus sign", removed)
	}
	if !strings.Contains(added, "3") || !strings.Contains(added, "+func renewed()") {
		t.Errorf("added row = %q, want new line number 3 and a plus sign", added)
	}
	later := uitest.RowWith(t, m, uitest.Medium, "added()")
	if !strings.Contains(later, "21") {
		t.Errorf("row in the second hunk = %q, want new line number 21", later)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "@@ -20,3 +20,4 @@ func later() {")
}
