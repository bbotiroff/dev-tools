package send_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_ClearSent_SentCommentsStayVisibleUntilXClearsThem(t *testing.T) {
	m, store, _ := uitest.Sending(t, ui.Options{}, "a remark")
	uitest.Press(m, "x")
	uitest.WantDrawn(t, m, uitest.Medium, "No sent comments")

	uitest.Press(m, "s", "y", "j") // any key, to dismiss the message
	uitest.WantDrawn(t, m, uitest.Medium, "a remark", "sent")

	uitest.Press(m, "x")
	if len(store.All()) != 0 {
		t.Errorf("x left %d comments", len(store.All()))
	}
	uitest.WantNotDrawn(t, m, uitest.Medium, "a remark")
}

func TestModel_ClearSent_XLeavesUnsentCommentsAlone(t *testing.T) {
	m, store, _ := uitest.Sending(t, ui.Options{}, "sent one")
	uitest.Press(m, "s", "y")
	uitest.Press(m, "c")
	uitest.Press(m, "still a draft", "enter")

	uitest.Press(m, "x")

	if got := uitest.Only(t, store); got.Text != "still a draft" {
		t.Errorf("x left %+v, want only the draft", got)
	}
}
