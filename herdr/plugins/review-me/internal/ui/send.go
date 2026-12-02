package ui

import (
	"errors"
	"fmt"
	"strings"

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

// delivery is text the reviewer hands to an agent with a y: the comments, or
// what the hooks printed when they refused a commit. Both go the same way,
// through offer, ask and deliver; only the words, and what follows the
// paste, differ.
type delivery struct {
	title  string                    // the title of its questions
	ask    func(label string) string // the question, for the agent named
	pick   string                    // the title of the list of agents, when there are several
	noun   string                    // what goes, opening a sentence: "The comments"
	kept   string                    // ends a message saying nothing was sent
	unsure string                    // ends the message saying the paste may not have arrived
	text   func() string             // what is pasted, read as it goes; "" sends nothing
	done   func(label string)        // after the paste
	back   func()                    // when nothing was sent: back to where the send began; may be nil
}

// sentence joins the parts of a message that are not empty.
func sentence(parts ...string) string {
	var kept []string
	for _, part := range parts {
		if part != "" {
			kept = append(kept, part)
		}
	}
	return strings.Join(kept, " ")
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
	m.offer(m.commentDelivery(len(unsent)))
}

// commentDelivery is how the unsent comments go.
func (m *Model) commentDelivery(n int) delivery {
	var ids []int
	return delivery{
		title: "Send comments",
		ask: func(label string) string {
			return fmt.Sprintf("Send %s to %s?", countOf(len(m.comments.Unsent())), label)
		},
		pick:   "Send " + countOf(n) + " to which agent?",
		noun:   "The comments",
		kept:   "Your comments are kept.",
		unsure: "They stay unsent here.",
		text: func() string {
			unsent := m.comments.Unsent()
			ids = ids[:0]
			for _, c := range unsent {
				ids = append(ids, c.ID)
			}
			if len(unsent) == 0 {
				return ""
			}
			return review.Payload(m.Opts.ReviewPrefix, unsent)
		},
		done: func(label string) {
			if err := m.comments.MarkSent(ids); err != nil {
				m.flash = "Sent, but that could not be recorded on disk: " + err.Error()
				return
			}
			m.flash = fmt.Sprintf("Sent %s to %s. They are in its input; nothing was submitted. q closes the review.", countOf(len(ids)), label)
		},
	}
}

// offer finds the agents d could go to, and asks about the one, or lets the
// reviewer pick among several.
func (m *Model) offer(d delivery) {
	back := func() {
		if d.back != nil {
			d.back()
		}
	}
	if m.Opts.Sender == nil {
		m.flash = "Sending needs Herdr: this pane was not opened by it."
		back()
		return
	}
	targets, err := m.Opts.Sender.Targets()
	switch {
	case err != nil:
		m.flash = "Not sent: " + err.Error()
		back()
	case len(targets) == 0:
		m.flash = sentence("Not sent: there is no agent in this tab.", d.kept)
		back()
	case len(targets) == 1:
		m.ask(d, targets[0])
	default:
		items := make([]pickItem, len(targets))
		for i, target := range targets {
			items[i] = pickItem{label: agentLabel(target) + "  " + target.Status, value: target.PaneID}
		}
		m.Picker = &picker{
			title: d.pick,
			items: items,
			choose: func(values []string) {
				for _, target := range targets {
					if target.PaneID == values[0] {
						m.ask(d, target)
					}
				}
			},
			cancel: d.back,
		}
	}
}

func (m *Model) ask(d delivery, target herdr.Agent) {
	m.Confirm = &confirmation{
		title:    d.title,
		Question: d.ask(agentLabel(target)),
		keys:     "y sends · any other key cancels",
		yes:      func() { m.deliver(d, target, false) },
		cancel:   d.back,
	}
}

// deliver pastes d into the agent's input. It runs only from a "y" answer.
// Whatever goes wrong, what was to be sent stays as it was.
func (m *Model) deliver(d delivery, target herdr.Agent, evenIfUnknown bool) {
	text := d.text()
	if text == "" {
		return
	}
	back := func() {
		if d.back != nil {
			d.back()
		}
	}
	label := agentLabel(target)
	err := m.Opts.Sender.Send(target, text, evenIfUnknown)
	switch {
	case errors.Is(err, app.ErrBlocked):
		m.flash = sentence("Not sent: "+label+" is at a permission prompt or a question.", d.kept)
		back()
	case errors.Is(err, app.ErrUnknown):
		m.Confirm = &confirmation{
			title:    d.title,
			Question: sentence("Herdr cannot tell what "+label+" is doing. To look at its pane first, cancel; then q closes the review.", d.kept),
			keys:     "y sends anyway · any other key cancels",
			yes:      func() { m.deliver(d, target, true) },
			cancel:   d.back,
		}
	case errors.Is(err, app.ErrUncertain):
		// The request went out and then something failed, so the text may be
		// sitting in the agent's input. Claiming it is not would invite a
		// second copy.
		m.flash = sentence(d.noun+" may or may not have reached "+label+" ("+err.Error()+"). q closes the review: check its input before sending again.", d.unsure)
	case err != nil:
		m.flash = sentence("Not sent: "+err.Error()+".", d.kept)
		back()
	default:
		d.done(label)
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
