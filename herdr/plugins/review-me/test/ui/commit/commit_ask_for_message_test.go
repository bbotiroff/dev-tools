package commit_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_AskForMessage_CAsksBeforeTheProgramIsRun(t *testing.T) {
	m, src, agent := uitest.Committing(t)

	uitest.Press(m, "C")

	uitest.WantModal(t, m, "Commit", "Commit 2 staged files", "Ask claude for a message?", "312 lines", "Anthropic",
		"y asks · n you write it · p another program")
	if agent.Asked != 0 || len(src.Made) != 0 {
		t.Errorf("C alone ran the program %d time(s) and committed %d time(s)", agent.Asked, len(src.Made))
	}
}

func TestModel_AskForMessage_NOpensAnEmptyBoxWithoutRunningTheProgram(t *testing.T) {
	m, _, agent := uitest.Committing(t)

	uitest.Press(m, "C", "n")

	if agent.Asked != 0 {
		t.Error("the program ran")
	}
	if got := boxText(m); got != "" {
		t.Errorf("box = %q, want it empty", got)
	}
}

func TestModel_AskForMessage_AnyOtherAnswerCancels(t *testing.T) {
	m, src, agent := uitest.Committing(t)

	uitest.Press(m, "C", "x")

	if agent.Asked != 0 || m.Editor != nil || len(src.Made) != 0 {
		t.Errorf("after cancelling: ran %d, box open %v, commits %d", agent.Asked, m.Editor != nil, len(src.Made))
	}
}

func TestModel_AskForMessage_UnreadableStagedChangesOpenTheBoxAndSayWhy(t *testing.T) {
	m, _, agent := uitest.Committing(t)
	agent.PrepErr = errors.New("git diff: exit 128")

	uitest.Press(m, "C")

	if m.Editor == nil || !m.CommitBox {
		t.Fatal("the box did not open")
	}
	uitest.WantDrawn(t, m, uitest.Wide, "could not be read", "git diff: exit 128")
	if agent.Asked != 0 {
		t.Error("the program ran")
	}
}

// What the question named is what runs, with what it described: the pick
// may change, and more may be staged, while the question is open.
func TestModel_AskForMessage_TheProgramRunIsTheOneTheQuestionNamedWithTheRequestItDescribed(t *testing.T) {
	m, _, agent := uitest.Committing(t)

	uitest.Press(m, "C")
	agent.ChosenName = "codex"
	agent.Request = harness.Request{Text: "a request about other changes", Lines: 9}
	uitest.Press(m, "y")
	uitest.Settle(t, m)

	if len(agent.Targets) != 1 || agent.Targets[0] != "claude" {
		t.Errorf("ran %v, want claude, named in the question", agent.Targets)
	}
	if len(agent.Requests) != 1 || agent.Requests[0] != "the request" {
		t.Errorf("gave it %q, want the request the question described", agent.Requests)
	}
}
