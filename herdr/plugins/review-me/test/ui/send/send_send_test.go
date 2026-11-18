package send_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// The plugin never sends on its own: without s followed by y, nothing goes
// to the agent, whatever else is pressed and whatever is typed into a
// comment or a filter.
func TestModel_Send_NothingIsSentWithoutSAndY(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
	keys := []string{
		"j", "k", "u", "b", "t", "g", "esc", "B", "esc", "G", "esc", "r", "|", "tab", "tab", "l", "esc",
		"n", "N", "?", "j", "v", "j", "c", "yes send it", "enter", "e", "y", "enter", "d", "n", "]", "[",
		"f", "F", "left", "right", "home", "end", "pgup", "pgdn", "y", "Y", "S", "enter", "x", "y",
	}
	for round := 0; round < 3; round++ {
		uitest.Press(m, keys...)
		m.Update(tty.Paste{Text: "s\ny\n"})
		m.Update(tty.Focus{In: true})
		m.Update(tty.Resize{Width: uitest.Medium + round, Height: 40})
	}

	if len(sender.Sent) != 0 {
		t.Errorf("something was sent without s and y: %+v", sender.Sent)
	}
}

func TestModel_Send_TypingSAndYIntoACommentSendsNothing(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{})

	uitest.Press(m, "c")
	uitest.Press(m, "s", "y", "sys", "enter")

	if len(sender.Sent) != 0 {
		t.Error("letters typed into a comment sent it")
	}
	if got := uitest.Only(t, store).Text; got != "sysys" {
		t.Errorf("comment text = %q", got)
	}
}

func TestModel_Send_NeedsHerdr(t *testing.T) {
	store, _ := review.Open("")
	m := uitest.Start(uitest.NewSource(), ui.Options{Comments: store}) // no Sender: the pane was started by hand
	m.Update(tty.Resize{Width: uitest.Medium, Height: 40})
	uitest.Press(m, "enter", "c")
	uitest.Press(m, "a remark", "enter")

	uitest.Press(m, "s")

	uitest.WantDrawn(t, m, uitest.Medium, "Herdr")
	if len(store.Unsent()) != 1 {
		t.Error("the comment was lost")
	}
}

func TestModel_Send_WithNothingUnsentTheAgentsAreNotEvenLookedUp(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{})

	uitest.Press(m, "s")

	uitest.WantDrawn(t, m, uitest.Medium, "No unsent comments")
	if sender.Asked != 0 || m.Confirm != nil {
		t.Error("s went ahead although there is nothing to send")
	}
}

func TestModel_Send_WithNoAgentInTheTabNothingIsSentAndCommentsAreKept(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.TargetList = nil

	uitest.Press(m, "s")
	uitest.WantDrawn(t, m, uitest.Medium, "no agent", "kept")
	uitest.Press(m, "y") // there was no question, so this answers nothing

	if len(sender.Sent) != 0 || len(store.Unsent()) != 1 {
		t.Errorf("sent %d, unsent %d; want 0 and 1", len(sender.Sent), len(store.Unsent()))
	}
}

func TestModel_Send_SeveralAgentsMeansChoosingOne(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
	codex := herdr.Agent{PaneID: "w3:p4", TabID: "w3:t1", Kind: "codex", Name: "helper", Status: "working"}
	sender.TargetList = []herdr.Agent{uitest.Claude, codex}

	uitest.Press(m, "s")
	uitest.WantDrawn(t, m, uitest.Medium, "claude", "w3:p1", "helper", "w3:p4")
	if len(sender.Sent) != 0 || m.Confirm != nil {
		t.Fatal("with two agents, s must ask which one before anything else")
	}

	uitest.Press(m, "down", "enter")
	uitest.WantDrawn(t, m, uitest.Medium, "Send 1 comment to", "helper")
	uitest.Press(m, "y")

	if len(sender.Sent) != 1 || sender.Sent[0].Target != codex {
		t.Errorf("sent = %+v, want one delivery to the chosen agent", sender.Sent)
	}
}

func TestModel_Send_AProblemListingAgentsIsReported(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.TargetsErr = errors.New("this pane does not know which tab it is in")

	uitest.Press(m, "s")

	uitest.WantDrawn(t, m, uitest.Medium, "Not sent", "which tab")
}

func TestModel_Send_SWorksFromTheFileListToo(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")

	uitest.Press(m, "esc", "s", "y")

	if len(sender.Sent) != 1 {
		t.Errorf("deliveries = %d, want 1", len(sender.Sent))
	}
}
