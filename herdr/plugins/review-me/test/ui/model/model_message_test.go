package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Seen while building this: in an 80-column pane the end of the messages,
// "Your comments are kept" and "y sends", was cut off.
func TestModel_Message_MessagesAndQuestionsAreWrappedNotCut(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
	m.Update(tty.Resize{Width: 34, Height: 30})
	sender.SendErrs = []error{app.ErrUnknown, app.ErrBlocked}

	uitest.Press(m, "s")
	if !strings.Contains(uitest.ModalText(m), "y sends · any other key cancels") {
		t.Errorf("the question was cut:\n%s", uitest.DrawnText(m, 34))
	}
	uitest.Press(m, "y")
	if !strings.Contains(uitest.ModalText(m), "y sends anyway · any other key cancels") {
		t.Errorf("the second question was cut:\n%s", uitest.DrawnText(m, 34))
	}
	uitest.Press(m, "y")
	refused := strings.Join(strings.Fields(uitest.DrawnText(m, 34)), " ")
	if !strings.Contains(refused, "Your comments are kept.") {
		t.Errorf("the refusal was cut:\n%s", uitest.DrawnText(m, 34))
	}
	if rows := m.View(); len(rows) != 30 {
		t.Errorf("view has %d rows with a wrapped message, want 30", len(rows))
	}
}
