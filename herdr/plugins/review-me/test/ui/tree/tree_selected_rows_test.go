package tree_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// One key press either stages or unstages. A selection that reaches into the
// other section leaves the rows there alone.
func TestModel_SelectedRows_ASelectionStaysInItsOwnSection(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)
	uitest.Press(m, uitest.Space) // app/model.go is staged; the cursor is on app/view.go

	uitest.Press(m, "v", "k", "k", "k", "k") // up over the folder and the heading, into Staged
	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go"}, []string{"app/view.go"})
	uitest.WantCalls(t, "unstage", src.UnstageCalls)
}
