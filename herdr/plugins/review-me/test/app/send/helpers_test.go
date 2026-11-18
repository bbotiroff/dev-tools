package send_test

import (
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// fakeAgents is a Herdr with a fixed set of agents. It records every paste.
type fakeAgents struct {
	agents   []herdr.Agent
	listErr  error
	getErr   error
	pasteErr error
	paneErr  error
	movedTo  string // the tab the review pane has been moved to, if any

	asked  []string // every agent.get target, in order
	pasted []paste
}

type paste struct{ paneID, text string }

func (f *fakeAgents) AgentList() ([]herdr.Agent, error) { return f.agents, f.listErr }

// PaneGet says where the review pane is now. Unless told otherwise it is
// still in the tab it was opened in.
func (f *fakeAgents) PaneGet(paneID string) (herdr.Pane, error) {
	if f.paneErr != nil {
		return herdr.Pane{}, f.paneErr
	}
	tab := f.movedTo
	if tab == "" {
		tab = "w3:t1"
	}
	return herdr.Pane{PaneID: paneID, TabID: tab}, nil
}

func (f *fakeAgents) AgentGet(target string) (herdr.Agent, error) {
	f.asked = append(f.asked, target)
	if f.getErr != nil {
		return herdr.Agent{}, f.getErr
	}
	for _, agent := range f.agents {
		if agent.PaneID == target {
			return agent, nil
		}
	}
	return herdr.Agent{}, &herdr.Error{Code: "agent_not_found", Message: target}
}

func (f *fakeAgents) Paste(paneID, text string) error {
	f.pasted = append(f.pasted, paste{paneID, text})
	return f.pasteErr
}

func agent(pane, tab, status string) herdr.Agent {
	return herdr.Agent{PaneID: pane, TabID: tab, WorkspaceID: "w3", Kind: "claude", Status: status}
}

// sender is a review pane w3:p9 in tab w3:t1.
func sender(api *fakeAgents) app.Sender {
	return app.Sender{API: api, PaneID: "w3:p9", TabID: "w3:t1"}
}
