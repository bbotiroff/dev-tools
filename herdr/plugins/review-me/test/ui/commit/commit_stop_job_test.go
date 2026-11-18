package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_StopJob_EscStopsTheProgram(t *testing.T) {
	m, src, agent := uitest.Committing(t)
	agent.Gate = make(chan struct{})

	uitest.Press(m, "C", "y", "esc")
	uitest.Settle(t, m) // the cancelled job still reports

	if !agent.Cancelled {
		t.Error("the program was not stopped")
	}
	if m.Editor != nil {
		t.Error("the box is still open")
	}
	if len(src.Made) != 0 {
		t.Error("something was committed")
	}
}

func TestModel_StopJob_EnterOnAnEmptyBoxStopsWaitingAndSaysSo(t *testing.T) {
	m, src, agent := uitest.Committing(t)
	agent.Gate = make(chan struct{})

	uitest.Press(m, "C", "y", "enter")
	uitest.Settle(t, m)

	if !agent.Cancelled {
		t.Error("the request kept running after the box closed")
	}
	uitest.WantDrawn(t, m, uitest.Wide, "message is empty")
	if len(src.Made) != 0 {
		t.Error("something was committed")
	}
}
