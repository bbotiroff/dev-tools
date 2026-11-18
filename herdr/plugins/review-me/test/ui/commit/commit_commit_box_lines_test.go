package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// The box is drawn wherever the keys are, also when a narrow pane shows the
// list alone.
func TestModel_CommitBoxLines_TheBoxIsShownInANarrowPane(t *testing.T) {
	m, _, _ := uitest.Committing(t)
	m.Update(tty.Resize{Width: uitest.Medium, Height: 30})

	uitest.Press(m, "C", "n", "Visible here")

	uitest.WantDrawn(t, m, uitest.Medium, "Commit message", "Visible here")
}
