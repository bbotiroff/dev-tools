package send_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_AskToSend_AnyAnswerButYSendsNothing(t *testing.T) {
	for _, answer := range []string{"n", "enter", "esc", "Y", "s", "q"} {
		m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")

		uitest.Press(m, "s", answer)

		if len(sender.Sent) != 0 {
			t.Errorf("answering %q sent the comments", answer)
		}
		if len(store.Unsent()) != 1 {
			t.Errorf("answering %q changed the comments", answer)
		}
	}
}
