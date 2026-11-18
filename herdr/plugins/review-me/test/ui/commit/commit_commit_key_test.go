package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_CommitKey_WithNoProgramInstalledTheBoxOpensAndSaysWhy(t *testing.T) {
	m, _, agent := uitest.Committing(t)
	agent.Installed = nil

	uitest.Press(m, "C")

	if m.Editor == nil || !m.CommitBox {
		t.Fatal("the box did not open")
	}
	uitest.WantDrawn(t, m, uitest.Wide, "No claude or codex on your PATH")
	if agent.Asked != 0 || agent.Prepared != 0 {
		t.Errorf("ran %d, read the staged changes %d times", agent.Asked, agent.Prepared)
	}
}

func TestModel_CommitKey_ALaterCDoesNotAskForTheProgramAgain(t *testing.T) {
	m, _, agent := uitest.Committing(t)

	uitest.Press(m, "C")

	if m.Picker != nil || len(agent.Choices) != 0 {
		t.Error("the program was asked for again")
	}
	uitest.WantModal(t, m, "Commit", "Ask claude for a message?")
}

func TestModel_CommitKey_CommittingNeedsSomethingStagedInTheUncommittedScope(t *testing.T) {
	m, _, _ := uitest.Committing(t)
	uitest.Press(m, "b", "C")
	uitest.WantDrawn(t, m, uitest.Wide, "uncommitted scope")

	src := uitest.StagingSource() // nothing staged
	n := uitest.Start(src, ui.Options{Suggester: &uitest.FakeSuggester{}})
	n.Update(tty.Resize{Width: uitest.Wide, Height: 40})
	uitest.Press(n, "C")
	uitest.WantDrawn(t, n, uitest.Wide, "Nothing is staged")
	if n.Editor != nil {
		t.Error("the box opened with nothing to commit")
	}
}

// Nothing is committed without C, then Enter in the box, then y; and the
// program is run only after C and then y. Every key alone, plain and with
// every modifier, in each state, followed by a "y".
func TestModel_CommitKey_NothingIsCommittedWithoutCThenEnterThenY(t *testing.T) {
	var keys []tty.Key
	for held := 0; held < 8; held++ {
		ctrl, alt, shift := held&1 != 0, held&2 != 0, held&4 != 0
		for r := rune(' '); r <= '~'; r++ {
			keys = append(keys, tty.Key{Rune: r, Ctrl: ctrl, Alt: alt, Shift: shift})
		}
		for name := range uitest.NamedKeys {
			keys = append(keys, tty.Key{Name: name, Ctrl: ctrl, Alt: alt, Shift: shift})
		}
	}
	states := map[string]func(*ui.Model){
		"on a staged file":      func(m *ui.Model) {},
		"on a file":             func(m *ui.Model) { uitest.GoToRow(t, m, "docs/notes.md") },
		"in the diff":           func(m *ui.Model) { uitest.Press(m, "enter") },
		"in the box":            func(m *ui.Model) { uitest.Press(m, "C", "n", "draft") },
		"at the final question": func(m *ui.Model) { uitest.Press(m, "C", "n", "draft", "enter") },
		"while the program writes": func(m *ui.Model) {
			m.Opts.Suggester.(*uitest.FakeSuggester).Gate = make(chan struct{})
			uitest.Press(m, "C", "y")
		},
		"at the program pick": func(m *ui.Model) {
			m.Opts.Suggester.(*uitest.FakeSuggester).ChosenName = ""
			uitest.Press(m, "C")
		},
	}
	for state, reach := range states {
		for _, key := range keys {
			src := uitest.StagingSource()
			src.ChangeLists[git.Uncommitted][0].Staged = true
			agent := &uitest.FakeSuggester{Installed: []harness.Program{uitest.ClaudeProgram, uitest.CodexProgram}, ChosenName: "claude",
				Request: harness.Request{Text: "the request", Lines: 1}, Message: uitest.Suggestion}
			m := uitest.Start(src, ui.Options{Suggester: agent})
			m.Update(tty.Resize{Width: uitest.Medium, Height: 40})
			reach(m)

			m.Update(key)
			uitest.Press(m, "y")
			m.Update(tty.Paste{Text: "C\ny\n"})
			if agent.Gate != nil {
				close(agent.Gate) // let the program run in the setup answer
			}
			// Work started in the background reports when it is done; a
			// commit started by mistake would only show then.
			for m.Job != 0 {
				uitest.Settle(t, m)
			}

			// The box was reached with C; Enter there, then the y that
			// follows, is the one way through. Anything else committing is
			// a failure.
			deliberate := (state == "in the box" && key.String() == "enter") ||
				(state == "at the final question" && key.String() == "y")
			if len(src.Made) != 0 && !deliberate {
				t.Errorf("%s, the key %q: committed %q", state, key.String(), src.Made)
			}
			if deliberate && len(src.Made) != 1 {
				t.Errorf("C, Enter in the box, then y committed %d times, want once", len(src.Made))
			}
			asked := agent.Asked
			if state == "while the program writes" {
				asked-- // run in the setup
			}
			// The program runs after C and y; at the pick, after Enter picks it
			// and y answers the question that follows.
			viaC := key.String() == "C" && state != "in the box" && state != "at the final question" && state != "at the program pick"
			viaPick := state == "at the program pick" && key.String() == "enter"
			if asked != 0 && !viaC && !viaPick {
				t.Errorf("%s, the key %q: the program was run", state, key.String())
			}
		}
	}
}
