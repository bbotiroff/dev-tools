package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_StartSuggest_YRunsTheProgramAndTheBoxFillsWithItsMessage(t *testing.T) {
	m, src, agent := uitest.Committing(t)

	uitest.Press(m, "C", "y")
	uitest.WantDrawn(t, m, uitest.Wide, "claude is writing")
	uitest.Settle(t, m)

	if agent.Asked != 1 {
		t.Errorf("the program ran %d times, want once", agent.Asked)
	}
	if got := boxText(m); got != uitest.Suggestion {
		t.Errorf("box = %q, want the suggestion", got)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "suggested by claude", "Add staging sections")
	if len(src.Made) != 0 {
		t.Error("the suggestion was committed without being read")
	}
}
