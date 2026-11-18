package uitest

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

type Delivery struct {
	Target        herdr.Agent
	Text          string
	EvenIfUnknown bool
}

// FakeSender stands in for Herdr: it has a fixed set of agents and records
// every delivery it is asked to make.
type FakeSender struct {
	TargetList []herdr.Agent
	TargetsErr error
	SendErrs   []error // the results of successive deliveries; nil once used up
	Asked      int     // how many times the agents were listed
	Sent       []Delivery
}

func (f *FakeSender) Targets() ([]herdr.Agent, error) {
	f.Asked++
	return f.TargetList, f.TargetsErr
}

func (f *FakeSender) Send(target herdr.Agent, text string, evenIfUnknown bool) error {
	f.Sent = append(f.Sent, Delivery{target, text, evenIfUnknown})
	if len(f.SendErrs) == 0 {
		return nil
	}
	err := f.SendErrs[0]
	f.SendErrs = f.SendErrs[1:]
	return err
}

var Claude = herdr.Agent{PaneID: "w3:p1", TabID: "w3:t1", Kind: "claude", Status: "idle"}

// Sending returns a model with the diff of a.go open, one agent in its tab,
// and the given comments already written on the first lines of a.go.
func Sending(t *testing.T, opts ui.Options, comments ...string) (*ui.Model, *review.Store, *FakeSender) {
	t.Helper()
	store, err := review.Open("")
	if err != nil {
		t.Fatal(err)
	}
	sender := &FakeSender{TargetList: []herdr.Agent{Claude}}
	opts.Comments, opts.Sender = store, sender
	m := Start(NewSource(), opts)
	m.Update(tty.Resize{Width: Medium, Height: 40})
	Press(m, "enter", "home") // the comments go on lines 1, 2, …, not from the first change
	for _, text := range comments {
		Press(m, "c")
		Press(m, text, "enter")
		Press(m, "j")
	}
	return m, store, sender
}
