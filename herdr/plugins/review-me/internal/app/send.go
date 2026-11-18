package app

import (
	"errors"
	"fmt"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

var (
	// ErrBlocked means the agent is at a permission prompt or a question.
	// Text pasted there could answer it, so nothing is sent.
	ErrBlocked = errors.New("the agent is waiting at a permission prompt or a question")
	// ErrUnknown means the agent's state is not one known to be safe to paste
	// into: Herdr cannot classify it, or reports a state this code has never
	// heard of.
	ErrUnknown = errors.New("Herdr cannot tell what the agent is doing")
	// ErrUncertain means the paste was attempted and then something failed.
	// The text may or may not have arrived.
	ErrUncertain = errors.New("the paste may or may not have arrived")
)

// readyStates are the agent states in which text is pasted without asking a
// second time. Everything else is treated as unknown, including any state
// Herdr may add later.
var readyStates = map[string]bool{"idle": true, "done": true, "working": true}

// AgentAPI is the part of the Herdr client that sending comments uses.
type AgentAPI interface {
	PaneGet(paneID string) (herdr.Pane, error)
	AgentList() ([]herdr.Agent, error)
	AgentGet(target string) (herdr.Agent, error)
	Paste(paneID, text string) error
}

// Sender hands text to an agent in the review pane's tab. It only decides
// whether a paste may happen and into which pane; when to send, and what, is
// the reviewer's decision, made in the pane.
type Sender struct {
	API    AgentAPI
	PaneID string // the review pane itself
	TabID  string // the tab it was opened in, used only when PaneID is unknown
}

// tab returns the tab the review pane is in now. A pane can be moved, so
// Herdr is asked rather than the answer from when the pane opened reused.
// When it cannot be established, nothing is guessed.
func (s Sender) tab() (string, error) {
	if s.PaneID == "" {
		if s.TabID == "" {
			return "", errors.New("this pane does not know which tab it is in, so it cannot tell which agent shares it")
		}
		return s.TabID, nil
	}
	pane, err := s.API.PaneGet(s.PaneID)
	if err != nil || pane.TabID == "" {
		return "", fmt.Errorf("this pane cannot find out which tab it is in, so it cannot tell which agent shares it: %v", err)
	}
	return pane.TabID, nil
}

// eligible reports whether a pane holds an agent the comments may go to: an
// agent, in the review pane's tab, and not the review pane.
func (s Sender) eligible(agent herdr.Agent, tab string) bool {
	return tab != "" && agent.Kind != "" && agent.TabID == tab && agent.PaneID != s.PaneID
}

// Targets lists the agents the comments can be sent to.
func (s Sender) Targets() ([]herdr.Agent, error) {
	tab, err := s.tab()
	if err != nil {
		return nil, err
	}
	agents, err := s.API.AgentList()
	if err != nil {
		return nil, err
	}
	var targets []herdr.Agent
	for _, agent := range agents {
		if s.eligible(agent, tab) {
			targets = append(targets, agent)
		}
	}
	return targets, nil
}

// Send pastes text into the agent's input, once, and submits nothing.
//
// The agent's state is read again immediately before the paste, because what
// a list showed a moment ago may no longer hold. A blocked agent is always
// refused. An agent in any state other than idle, done or working is refused
// unless evenIfUnknown says the reviewer has looked and wants to go ahead.
//
// An error that is not ErrUncertain means nothing was sent.
func (s Sender) Send(target herdr.Agent, text string, evenIfUnknown bool) error {
	if text == "" {
		return errors.New("there is nothing to send")
	}
	tab, err := s.tab()
	if err != nil {
		return err
	}
	now, err := s.API.AgentGet(target.PaneID)
	if err != nil {
		return err
	}
	switch {
	case now.PaneID != target.PaneID || !s.eligible(now, tab):
		return errors.New("that pane no longer holds an agent in this tab")
	case now.LaunchPending:
		return errors.New("the agent is still starting")
	case now.Status == "blocked":
		return ErrBlocked
	case !readyStates[now.Status] && !evenIfUnknown:
		return ErrUnknown
	}
	if err := s.API.Paste(now.PaneID, text); err != nil {
		return fmt.Errorf("%w: %v", ErrUncertain, err)
	}
	return nil
}
