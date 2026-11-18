package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// The first time, you pick the program. It is what C uses from then on.
func TestModel_PickProgram_TheFirstCAsksWhichProgramWritesTheMessages(t *testing.T) {
	m, _, agent := uitest.Committing(t)
	agent.ChosenName = ""

	uitest.Press(m, "C")

	uitest.WantDrawn(t, m, uitest.Wide, "Which program writes your commit messages?", "claude", "Anthropic", "codex", "OpenAI")
	if agent.Asked != 0 || agent.Prepared != 0 {
		t.Errorf("before a pick: ran %d, read the staged changes %d times", agent.Asked, agent.Prepared)
	}

	uitest.Press(m, "enter") // claude, listed first

	if len(agent.Choices) != 1 || agent.Choices[0] != "claude" {
		t.Errorf("picked %v, want claude", agent.Choices)
	}
	uitest.WantModal(t, m, "Commit", "Ask claude for a message?")
}

func TestModel_PickProgram_EscapingThePickRunsNothing(t *testing.T) {
	m, src, agent := uitest.Committing(t)
	agent.ChosenName = ""

	uitest.Press(m, "C", "esc")

	if m.Picker != nil || m.Confirm != nil || m.Editor != nil || agent.Asked != 0 || len(agent.Choices) != 0 || len(src.Made) != 0 {
		t.Errorf("after esc: picker %v, question %v, box %v, ran %d, picks %v", m.Picker != nil, m.Confirm != nil, m.Editor != nil, agent.Asked, agent.Choices)
	}
}

func TestModel_PickProgram_PPicksAnotherProgram(t *testing.T) {
	m, _, agent := uitest.Committing(t)

	uitest.Press(m, "C", "p")
	uitest.WantDrawn(t, m, uitest.Wide, "Which program writes your commit messages?")
	uitest.Press(m, "c", "o", "d", "e", "x", "enter")

	if len(agent.Choices) != 1 || agent.Choices[0] != "codex" {
		t.Fatalf("picked %v, want codex", agent.Choices)
	}
	uitest.WantModal(t, m, "Commit", "Ask codex for a message?", "OpenAI")
	uitest.Press(m, "y")
	uitest.Settle(t, m)
	if len(agent.Targets) != 1 || agent.Targets[0] != "codex" {
		t.Errorf("ran %v, want codex", agent.Targets)
	}
}
