package send_test

import (
	"errors"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestSender_Targets_AreTheAgentsOfTheReviewPanesOwnTab(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{
		agent("w3:p1", "w3:t1", "idle"),
		agent("w3:p2", "w3:t2", "idle"),   // another tab
		agent("w4:p1", "w4:t1", "idle"),   // another workspace
		{PaneID: "w3:p5", TabID: "w3:t1"}, // a pane with no agent in it
		agent("w3:p9", "w3:t1", "idle"),   // the review pane itself, should Herdr ever list it
		agent("w3:p6", "w3:t1", "working"),
	}}

	targets, err := sender(api).Targets()
	if err != nil {
		t.Fatal(err)
	}
	var panes []string
	for _, target := range targets {
		panes = append(panes, target.PaneID)
	}
	if want := []string{"w3:p1", "w3:p6"}; !reflect.DeepEqual(panes, want) {
		t.Errorf("targets = %v, want %v", panes, want)
	}
}

func TestSender_Targets_NeedToKnowWhichTabThePaneIsIn(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}}

	if _, err := (app.Sender{API: api}).Targets(); err == nil {
		t.Error("want an error when the pane does not know its own tab; guessing could pick an agent elsewhere")
	}
}

// The pane may have been moved to another tab since it was opened. "The
// review pane's tab" means the tab it is in now.
func TestSender_Targets_FollowThePaneToTheTabItIsInNow(t *testing.T) {
	api := &fakeAgents{
		agents:  []herdr.Agent{agent("w3:p1", "w3:t1", "idle"), agent("w3:p2", "w3:t2", "idle")},
		movedTo: "w3:t2",
	}

	targets, err := sender(api).Targets()
	if err != nil {
		t.Fatal(err)
	}
	if len(targets) != 1 || targets[0].PaneID != "w3:p2" {
		t.Errorf("targets = %+v, want only the agent in the tab the pane was moved to", targets)
	}
	if err := sender(api).Send(agent("w3:p1", "w3:t1", "idle"), "x", false); err == nil || len(api.pasted) != 0 {
		t.Errorf("sent to an agent in the tab the pane has left: err=%v pasted=%v", err, api.pasted)
	}
}

func TestSender_Targets_WhenThePanesOwnPlaceCannotBeReadNothingIsGuessed(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}, paneErr: errors.New("pane not found")}

	if _, err := sender(api).Targets(); err == nil {
		t.Error("Targets fell back to a guess when the pane's own tab could not be read")
	}
	if err := sender(api).Send(api.agents[0], "x", false); err == nil || len(api.pasted) != 0 {
		t.Errorf("Send went ahead: err=%v pasted=%v", err, api.pasted)
	}
}
