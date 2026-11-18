package send_test

import (
	"errors"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestSender_Send_PastesOnceIntoTheAgentsPane(t *testing.T) {
	for _, status := range []string{"idle", "done", "working"} {
		api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", status)}}

		if err := sender(api).Send(api.agents[0], "the comments", false); err != nil {
			t.Fatalf("status %s: %v", status, err)
		}
		if want := []paste{{"w3:p1", "the comments"}}; !reflect.DeepEqual(api.pasted, want) {
			t.Errorf("status %s: pasted %v, want %v", status, api.pasted, want)
		}
	}
}

// What the list said a moment ago is not enough: the agent's state is asked
// for again immediately before the paste.
func TestSender_Send_ChecksTheAgentsStateRightBeforePasting(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "blocked")}}
	stale := agent("w3:p1", "w3:t1", "idle") // what the pane saw earlier

	err := sender(api).Send(stale, "the comments", false)

	if !errors.Is(err, app.ErrBlocked) {
		t.Errorf("err = %v, want ErrBlocked", err)
	}
	if len(api.pasted) != 0 {
		t.Errorf("pasted %v into an agent at a permission prompt", api.pasted)
	}
	if !reflect.DeepEqual(api.asked, []string{"w3:p1"}) {
		t.Errorf("agent.get calls = %v, want one for w3:p1", api.asked)
	}
}

func TestSender_Send_ABlockedAgentIsRefusedEvenWhenTheCallerInsists(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "blocked")}}

	if err := sender(api).Send(api.agents[0], "x", true); !errors.Is(err, app.ErrBlocked) {
		t.Errorf("err = %v, want ErrBlocked", err)
	}
	if len(api.pasted) != 0 {
		t.Error("pasted into a blocked agent")
	}
}

func TestSender_Send_AnUnknownStateNeedsTheCallerToInsist(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "unknown")}}

	if err := sender(api).Send(api.agents[0], "x", false); !errors.Is(err, app.ErrUnknown) {
		t.Errorf("err = %v, want ErrUnknown", err)
	}
	if len(api.pasted) != 0 {
		t.Fatal("pasted without being told to go ahead")
	}

	if err := sender(api).Send(api.agents[0], "x", true); err != nil {
		t.Fatal(err)
	}
	if len(api.pasted) != 1 {
		t.Errorf("pasted %d times after insisting, want once", len(api.pasted))
	}
}

func TestSender_Send_RefusesWhatIsNotAnAgentInItsOwnTab(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{
		agent("w3:p2", "w3:t2", "idle"),
		{PaneID: "w3:p5", TabID: "w3:t1", Status: "idle"},
		agent("w3:p9", "w3:t1", "idle"),
	}}
	for _, target := range api.agents {
		if err := sender(api).Send(target, "x", true); err == nil {
			t.Errorf("Send to %+v succeeded", target)
		}
	}
	if err := sender(api).Send(agent("w3:p404", "w3:t1", "idle"), "x", true); err == nil {
		t.Error("Send to an agent that no longer exists succeeded")
	}
	if len(api.pasted) != 0 {
		t.Errorf("pasted %v", api.pasted)
	}
}

func TestSender_Send_RefusesAnEmptyPayload(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}}

	if err := sender(api).Send(api.agents[0], "", false); err == nil {
		t.Error("an empty paste was accepted")
	}
	if len(api.pasted) != 0 {
		t.Error("pasted nothing into the agent")
	}
}

func TestSender_Send_FailuresAreReturnedAndNothingIsRetried(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}, getErr: errors.New("no response within 5s")}
	if err := sender(api).Send(api.agents[0], "x", false); err == nil || len(api.pasted) != 0 {
		t.Errorf("err = %v, pasted = %v; want an error and no paste when the state cannot be read", err, api.pasted)
	}

	api = &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}, pasteErr: errors.New("pane closed")}
	if err := sender(api).Send(api.agents[0], "x", false); err == nil {
		t.Error("want the paste error back")
	}
	if len(api.pasted) != 1 {
		t.Errorf("the paste was attempted %d times, want exactly once", len(api.pasted))
	}
}

// Found by an independent review: only "blocked" and "unknown" were treated
// with care, so a state this code has never heard of would have been pasted
// into without a question.
func TestSender_Send_OnlyStatesKnownToBeSafeArePastedIntoWithoutASecondAnswer(t *testing.T) {
	for _, status := range []string{"starting", "paused", "", "BLOCKED", "waiting"} {
		api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", status)}}

		if err := sender(api).Send(api.agents[0], "x", false); !errors.Is(err, app.ErrUnknown) {
			t.Errorf("status %q: err = %v, want ErrUnknown", status, err)
		}
		if len(api.pasted) != 0 {
			t.Errorf("status %q: pasted without a second answer", status)
		}
	}
}

func TestSender_Send_AnAgentThatIsStillStartingIsRefused(t *testing.T) {
	starting := agent("w3:p1", "w3:t1", "idle")
	starting.LaunchPending = true
	api := &fakeAgents{agents: []herdr.Agent{starting}}

	if err := sender(api).Send(starting, "x", true); err == nil {
		t.Error("pasted into an agent that is still starting")
	}
	if len(api.pasted) != 0 {
		t.Error("pasted into an agent that is still starting")
	}
}

// Once the paste request has been written, a failure does not mean the text
// did not arrive. Saying "not sent" would invite sending it twice.
func TestSender_Send_AFailureDuringThePasteIsReportedAsUncertain(t *testing.T) {
	api := &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}, pasteErr: errors.New("read: no response within 5s")}

	err := sender(api).Send(api.agents[0], "x", false)

	if !errors.Is(err, app.ErrUncertain) {
		t.Errorf("err = %v, want ErrUncertain", err)
	}

	// A failure before the paste is certain: nothing was sent.
	api = &fakeAgents{agents: []herdr.Agent{agent("w3:p1", "w3:t1", "idle")}, getErr: errors.New("no response within 5s")}
	if err := sender(api).Send(api.agents[0], "x", false); errors.Is(err, app.ErrUncertain) {
		t.Errorf("a failure before the paste was reported as uncertain: %v", err)
	}
}
