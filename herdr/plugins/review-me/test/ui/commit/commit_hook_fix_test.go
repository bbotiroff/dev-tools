package commit_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

const lintOutput = "eslint: 2 problems\napp/model.go:12: unused variable x\n"

// refused commits with your hooks refusing, and leaves their box open.
func refused(t *testing.T, m *ui.Model, src *uitest.FakeSource, output string) {
	t.Helper()
	src.CommitErr = &git.ExitError{Args: git.CommitCommand, Code: 1, Stderr: output}
	uitest.Press(m, "C", "n", "Fix the lint", "enter", "y")
	uitest.Settle(t, m)
}

func TestModel_HookFix_SSendsWhatTheHooksPrintedToTheAgent(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	refused(t, m, src, lintOutput)
	uitest.WantModal(t, m, "Not committed", "app/model.go:12: unused variable x", "s sends this to the agent")

	uitest.Press(m, "s")
	uitest.WantModal(t, m, "Send to the agent",
		"what git and the hooks printed (2 lines) and the 2 staged file names to claude (w3:p1)", "nothing is submitted")
	if len(sender.Sent) != 0 {
		t.Fatal("something was sent before the question was answered")
	}

	uitest.Press(m, "y")
	if len(sender.Sent) != 1 {
		t.Fatalf("sent %d time(s), want once", len(sender.Sent))
	}
	text := sender.Sent[0].Text
	for _, want := range []string{"git commit exited 1", "Don't stage or commit", "- app/model.go", "- app/view.go", "app/model.go:12: unused variable x"} {
		if !strings.Contains(text, want) {
			t.Errorf("the text sent does not hold %q:\n%s", want, text)
		}
	}
	if _, _, _, _, open := uitest.ModalRows(m); open {
		t.Errorf("a box is still open:\n%s", uitest.DrawnText(m, uitest.Wide))
	}
	uitest.WantDrawn(t, m, uitest.Wide, "Pasted into the input of claude (w3:p1)")

	// The fix is the agent's; the commit is still yours, with your message.
	uitest.Press(m, "C")
	if got := boxText(m); got != "Fix the lint" {
		t.Errorf("box = %q, want the kept message", got)
	}
}

func TestModel_HookFix_CancellingGoesBackToTheBox(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	refused(t, m, src, lintOutput)

	uitest.Press(m, "s", "n")

	uitest.WantModal(t, m, "Not committed", "app/model.go:12: unused variable x")
	if len(sender.Sent) != 0 {
		t.Errorf("sent %d time(s) after a cancel", len(sender.Sent))
	}
}

func TestModel_HookFix_ABlockedAgentGetsNothingAndTheBoxComesBack(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	sender.SendErrs = []error{app.ErrBlocked}
	refused(t, m, src, lintOutput)

	uitest.Press(m, "s", "y")

	uitest.WantModal(t, m, "Not committed", "s sends this to the agent")
	uitest.WantDrawn(t, m, uitest.Wide, "is at a permission prompt")
}

func TestModel_HookFix_WithSeveralAgentsEscFromTheListGoesBackToTheBox(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	sender.TargetList = append(sender.TargetList, herdr.Agent{PaneID: "w3:p2", TabID: "w3:t1", Kind: "codex", Status: "idle"})
	refused(t, m, src, lintOutput)

	uitest.Press(m, "s")
	uitest.WantDrawn(t, m, uitest.Wide, "Send what the hooks printed to which agent?", "codex (w3:p2)")
	uitest.Press(m, "esc")

	uitest.WantModal(t, m, "Not committed", "app/model.go:12: unused variable x")
	if len(sender.Sent) != 0 {
		t.Errorf("sent %d time(s)", len(sender.Sent))
	}
}

// Any other key closes the box, and is not acted on.
func TestModel_HookFix_AnyOtherKeyClosesTheBox(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	refused(t, m, src, lintOutput)

	uitest.Press(m, "x") // would say "No sent comments to clear." if it were acted on

	if _, _, _, _, open := uitest.ModalRows(m); open {
		t.Error("the box is still open")
	}
	uitest.WantNotDrawn(t, m, uitest.Wide, "No sent comments")
	if len(sender.Sent) != 0 {
		t.Error("something was sent")
	}
}

func TestModel_HookFix_IsOfferedOnlyWithAnAgentToSendToAndHooksThatPrinted(t *testing.T) {
	t.Run("a pane Herdr did not open", func(t *testing.T) {
		m, src, _ := uitest.Committing(t)
		refused(t, m, src, lintOutput)
		uitest.WantModal(t, m, "Not committed", "any key closes this")
		if strings.Contains(uitest.ModalText(m), "s sends") {
			t.Errorf("s is offered without Herdr:\n%s", uitest.DrawnText(m, uitest.Wide))
		}
	})
	t.Run("a refusal that is not git's", func(t *testing.T) {
		m, src, _ := uitest.CommittingWithAgent(t)
		src.CommitErr = errors.New("a merge is in progress; finish it with git")
		uitest.Press(m, "C", "n", "Message", "enter", "y")
		uitest.Settle(t, m)
		uitest.WantModal(t, m, "Not committed", "a merge is in progress", "any key closes this")
		if strings.Contains(uitest.ModalText(m), "s sends") {
			t.Errorf("s is offered with nothing the hooks printed:\n%s", uitest.DrawnText(m, uitest.Wide))
		}
	})
}

// What a refusing hook says last explains it: a report taller than the box
// shows its end, and says that s sends all of it.
func TestModel_HookFix_ALongReportShowsItsEnd(t *testing.T) {
	m, src, sender := uitest.CommittingWithAgent(t)
	var lines []string
	for i := 1; i <= 120; i++ {
		lines = append(lines, fmt.Sprintf("problem %d in app/model.go", i))
	}
	lines = append(lines, "THE VERDICT: 120 problems")
	refused(t, m, src, strings.Join(lines, "\n")+"\n")

	uitest.WantModal(t, m, "Not committed", "THE VERDICT: 120 problems", "earlier lines · s sends all of them", "s sends this to the agent")
	if strings.Contains(uitest.ModalText(m), "problem 1 in") {
		t.Errorf("the start is shown instead of the end:\n%s", uitest.DrawnText(m, uitest.Wide))
	}

	uitest.Press(m, "s", "y")
	if len(sender.Sent) != 1 || !strings.Contains(sender.Sent[0].Text, "problem 1 in app/model.go") {
		t.Error("the text sent does not hold the whole report")
	}
}

func TestModel_HookFix_EarlierLinesAreCountedAsTheHooksPrintedThem(t *testing.T) {
	m, src, _ := uitest.CommittingWithAgent(t)
	var lines []string
	for i := 1; i <= 120; i++ {
		// Wider than the box: each line takes more than one of its rows.
		lines = append(lines, fmt.Sprintf("line %03d: %s", i, strings.Repeat("trailing spaces ", 6)))
	}
	refused(t, m, src, strings.Join(lines, "\n")+"\n")

	_, inside, _, _, ok := uitest.ModalRows(m)
	if !ok || len(inside) < 2 {
		t.Fatalf("no box with lines is drawn:\n%s", uitest.DrawnText(m, m.Width))
	}
	var hidden int
	if _, err := fmt.Sscanf(inside[0], "… %d earlier lines", &hidden); err != nil {
		t.Fatalf("the box does not start by saying how many lines are above: %q", inside[0])
	}
	// The box's own first two lines, "git commit stopped (exit 1). What it
	// printed:" and a blank one, are among the earlier lines.
	const header = 2
	if want := fmt.Sprintf("line %03d:", hidden-header+1); !strings.HasPrefix(inside[1], want) {
		t.Errorf("%d earlier lines are said to be cut, so the box should go on with %q; it goes on with %q",
			hidden, want, inside[1])
	}
}
