package ui

import (
	"errors"
	"fmt"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

// Sender hands the comments to an agent. app.Sender is the real one.
type Sender interface {
	// Targets lists the agents in the review pane's tab.
	Targets() ([]herdr.Agent, error)
	// Send pastes text into an agent's input and submits nothing. It
	// returns app.ErrBlocked or app.ErrUnknown when the agent's state rules
	// the paste out.
	Send(target herdr.Agent, text string, evenIfUnknown bool) error
}

// agentLabel names an agent for the reviewer: what it is and where.
func agentLabel(agent herdr.Agent) string {
	name := agent.Name
	if name == "" {
		name = agent.Kind
	}
	return name + " (" + agent.PaneID + ")"
}

func countOf(n int) string {
	if n == 1 {
		return "1 comment"
	}
	return fmt.Sprintf("%d comments", n)
}

// send is what the s key does. It never delivers anything itself: it finds
// out where the comments would go and asks. Only a "y" to that question
// reaches deliver.
func (m *Model) send() {
	if m.Opts.Sender == nil {
		m.flash = "Sending needs Herdr: this pane was not opened by it."
		return
	}
	unsent := m.comments.Unsent()
	if len(unsent) == 0 {
		m.flash = "No unsent comments."
		return
	}
	targets, err := m.Opts.Sender.Targets()
	switch {
	case err != nil:
		m.flash = "Not sent: " + err.Error()
	case len(targets) == 0:
		m.flash = "Not sent: there is no agent in this tab. Your comments are kept."
	case len(targets) == 1:
		m.askToSend(targets[0])
	default:
		items := make([]pickItem, len(targets))
		for i, target := range targets {
			items[i] = pickItem{label: agentLabel(target) + "  " + target.Status, value: target.PaneID}
		}
		m.Picker = &picker{
			title: "Send " + countOf(len(unsent)) + " to which agent?",
			items: items,
			choose: func(values []string) {
				for _, target := range targets {
					if target.PaneID == values[0] {
						m.askToSend(target)
					}
				}
			},
		}
	}
}

func (m *Model) askToSend(target herdr.Agent) {
	m.Confirm = &confirmation{
		title:    "Send comments",
		Question: fmt.Sprintf("Send %s to %s?", countOf(len(m.comments.Unsent())), agentLabel(target)),
		keys:     "y sends · any other key cancels",
		yes:      func() { m.deliver(target, false) },
	}
}

// deliver pastes the unsent comments into the agent's input. It runs only
// from a "y" answer. Whatever goes wrong, the comments stay as they were.
func (m *Model) deliver(target herdr.Agent, evenIfUnknown bool) {
	unsent := m.comments.Unsent()
	if len(unsent) == 0 {
		return
	}
	label := agentLabel(target)
	err := m.Opts.Sender.Send(target, review.Payload(m.Opts.ReviewPrefix, unsent), evenIfUnknown)
	switch {
	case errors.Is(err, app.ErrBlocked):
		m.flash = "Not sent: " + label + " is at a permission prompt or a question. Your comments are kept."
	case errors.Is(err, app.ErrUnknown):
		m.Confirm = &confirmation{
			title:    "Send comments",
			Question: "Herdr cannot tell what " + label + " is doing. To look at its pane first, cancel; then q closes the review. Your comments are kept.",
			keys:     "y sends anyway · any other key cancels",
			yes:      func() { m.deliver(target, true) },
		}
	case errors.Is(err, app.ErrUncertain):
		// The request went out and then something failed, so the text may be
		// sitting in the agent's input. Claiming it is not would invite a
		// second copy.
		m.flash = "The comments may or may not have reached " + label + " (" + err.Error() + "). q closes the review: check its input before sending again. They stay unsent here."
	case err != nil:
		m.flash = "Not sent: " + err.Error() + ". Your comments are kept."
	default:
		ids := make([]int, len(unsent))
		for i, c := range unsent {
			ids[i] = c.ID
		}
		if err := m.comments.MarkSent(ids); err != nil {
			m.flash = "Sent, but that could not be recorded on disk: " + err.Error()
			return
		}
		m.flash = fmt.Sprintf("Sent %s to %s. They are in its input; nothing was submitted. q closes the review.", countOf(len(unsent)), label)
	}
}

// clearSent is what the x key does: it removes the comments already sent.
func (m *Model) clearSent() {
	sent := false
	for _, c := range m.comments.All() {
		sent = sent || c.Sent
	}
	if !sent {
		m.flash = "No sent comments to clear."
		return
	}
	if err := m.comments.ClearSent(); err != nil {
		m.flash = "The change was not saved to disk: " + err.Error()
	}
}
