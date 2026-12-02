package commit_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// You may start writing while the program writes. What you typed is yours:
// the suggestion does not replace it.
func TestModel_Finish_TypingWhileTheProgramWritesKeepsYourText(t *testing.T) {
	m, _, agent := uitest.Committing(t)
	agent.Gate = make(chan struct{})

	uitest.Press(m, "C", "y", "My own words")
	close(agent.Gate)
	uitest.Settle(t, m)

	if got := boxText(m); got != "My own words" {
		t.Errorf("box = %q, want what was typed", got)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "suggestion arrived")
}

func TestModel_Finish_AFailedCommitSaysWhyAndKeepsTheMessage(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitErr = errors.New("git commit: exit 1: lint: 3 problems in app/model.go")
	uitest.Press(m, "C", "n", "Keep me", "enter", "y")
	uitest.Settle(t, m)

	uitest.WantModal(t, m, "Not committed", "lint: 3 problems in app/model.go", "Your message is kept: press C.")
	uitest.WantDrawn(t, m, uitest.Wide, " Staged (2)")

	uitest.Press(m, "x") // closes the box
	uitest.Press(m, "C") // the kept message is offered again, without asking for a new one
	if got := boxText(m); got != "Keep me" {
		t.Errorf("box = %q, want the message that was not committed", got)
	}
}

func TestModel_Finish_AProgramThatFailsSaysWhyInTheBox(t *testing.T) {
	m, src, agent := uitest.Committing(t)
	agent.Err = errors.New("claude: Not logged in")

	uitest.Press(m, "C", "y")
	uitest.Settle(t, m)

	uitest.WantDrawn(t, m, uitest.Wide, "no suggestion", "claude: Not logged in")
	if m.Editor == nil || boxText(m) != "" || len(src.Made) != 0 {
		t.Errorf("box open %v with %q, commits %d", m.Editor != nil, boxText(m), len(src.Made))
	}
}

// git reads the index again after the pre-commit hook. What a hook changed is
// committed, and said.
func TestModel_Finish_ACommitThatDiffersFromWhatWasConfirmedSaysSo(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Differs = []string{"app/model.go"}
	uitest.Press(m, "C", "n", "Formatted by a hook", "enter", "y")
	uitest.Settle(t, m)

	uitest.WantModal(t, m, "Committed abc1234", "not exactly what you confirmed", "app/model.go", "git show")
}

// Found by an independent review: a late suggestion replaced your own text.
func TestModel_Finish_ALateSuggestionNeverReplacesYourText(t *testing.T) {
	t.Run("the box opened again after a change", func(t *testing.T) {
		m, src, agent := uitest.Committing(t)
		agent.Gate = make(chan struct{})
		uitest.Press(m, "C", "y", "My own words")
		src.StagedPatches = map[string]string{"app/view.go": "@@ -1,1 +1,1 @@\n-old line\n+changed\n"}
		uitest.Press(m, "enter") // the box opens again, on "My own words"
		close(agent.Gate)
		uitest.Settle(t, m)
		if got := boxText(m); got != "My own words" {
			t.Errorf("box = %q, want your text", got)
		}
	})
	t.Run("a kept message", func(t *testing.T) {
		// A kept message reopens as it was, and the program is not asked: no
		// suggestion can arrive to replace it.
		m, src, agent := uitest.Committing(t)
		src.CommitErr = errors.New("git commit: exit 1: refused")
		uitest.Press(m, "C", "n", "Kept text", "enter", "y")
		uitest.Settle(t, m)
		src.CommitErr = nil
		uitest.Press(m, "x", "C")
		if got := boxText(m); got != "Kept text" || agent.Asked != 0 {
			t.Errorf("box = %q, program asked %d time(s); want the kept message and no program", got, agent.Asked)
		}
	})
	t.Run("at the final question", func(t *testing.T) {
		m, src, agent := uitest.Committing(t)
		agent.Gate = make(chan struct{})
		uitest.Press(m, "C", "y", "Typed", "enter") // the question is open; the program still writes
		src.CommitErr = errors.New("git commit: exit 1: refused")
		close(agent.Gate)
		uitest.Settle(t, m)
		uitest.Press(m, "y")
		uitest.Settle(t, m)
		uitest.Press(m, "x", "C")
		if got := boxText(m); got != "Typed" {
			t.Errorf("box = %q, want the text that was typed", got)
		}
	})
}

// Found by an independent review: the box showed only the last 8 lines of a
// long suggestion, and the final question only the subject.
func TestModel_Finish_ALongSuggestionIsReadFromItsFirstLine(t *testing.T) {
	m, _, agent := uitest.Committing(t)
	long := []string{"The subject line", ""}
	for i := 1; i <= 30; i++ {
		long = append(long, fmt.Sprintf("Detail line %d", i))
	}
	agent.Message = strings.Join(long, "\n")

	uitest.Press(m, "C", "y")
	uitest.Settle(t, m)

	uitest.WantDrawn(t, m, uitest.Wide, "The subject line", "more lines")
	uitest.Press(m, "enter")
	uitest.WantModal(t, m, "Commit", "The subject line", "32 lines", "the first")
	uitest.Press(m, "x") // any other key goes back to the box, to read it all
	if m.Editor == nil || !m.CommitBox {
		t.Error("cancelling the question did not go back to the box")
	}
}

func TestModel_Finish_AHookThatStartsWithABlankLineIsShownWhole(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitErr = &git.ExitError{Args: []string{"commit"}, Code: 1, Stderr: "> lint-staged\n\n  error: app/model.go fails\n"}

	uitest.Press(m, "C", "n", "Message", "enter", "y")
	uitest.Settle(t, m)

	uitest.WantModal(t, m, "Not committed", "> lint-staged", "error: app/model.go fails")
}

// When it is done, the footer says how many programs the hooks ran, and how
// long the commit took.
func TestModel_Finish_ASuccessfulCommitSaysHowManyProgramsRanAndForHowLong(t *testing.T) {
	programs := &uitest.FakePrograms{}
	hook := uitest.Process(201, "/bin/sh", ".git/hooks/pre-commit")
	programs.Set(uitest.TheCommit(200), hook, uitest.Process(202, "/repo/node_modules/.bin/prettier", "--write", "a.ts"))
	m, src := uitest.Watching(t, programs)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")
	uitest.WaitModal(t, m, "Running now · 2")
	programs.Set(uitest.TheCommit(200), hook)
	uitest.WaitModal(t, m, "Finished · 1")

	close(src.CommitGate)
	uitest.Settle(t, m)

	uitest.WantDrawn(t, m, uitest.Wide, "Committed abc1234: Lint first · 2 programs ran in ")
	if _, _, _, _, open := uitest.ModalRows(m); open {
		t.Errorf("a box is still open after the commit:\n%s", uitest.DrawnText(m, m.Width))
	}
}
