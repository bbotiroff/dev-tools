package modal_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestOverlay_AQuestionOpensAsABoxInTheMiddle(t *testing.T) {
	m, _, _ := uitest.Committing(t) // 120 x 40

	uitest.Press(m, "C")

	uitest.WantModal(t, m, "Commit", "Commit 2 staged files", "Ask claude for a message?", "y asks · n you write it · p another program · any other key cancels")
	_, _, top, left, _ := uitest.ModalRows(m)
	if left < 10 || top < 6 || top > 30 {
		t.Errorf("the box is at row %d, column %d; want it in the middle", top, left)
	}
	rows := uitest.Drawn(m, m.Width)
	if footer := rows[len(rows)-1]; strings.Contains(footer, "y asks") {
		t.Errorf("the question is in the footer too: %q", footer)
	}
}
