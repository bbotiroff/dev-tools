package uitest

import (
	"context"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// FakeSuggester picks and runs the program that writes the message, and
// answers with a fixed message.
type FakeSuggester struct {
	Installed  []harness.Program // installed
	ChosenName string            // the program picked before, if any
	Request    harness.Request   // what Prepare reads from what is staged
	PrepErr    error
	Message    string
	Err        error
	Gate       chan struct{} // when set, Suggest waits for it to close

	Prepared  int
	Choices   []string
	Asked     int
	Targets   []string // the programs run
	Requests  []string // what each was given
	Cancelled bool
}

var (
	ClaudeProgram = harness.Program{Name: "claude", Title: "Claude Code", Provider: "Anthropic", Path: "/bin/claude"}
	CodexProgram  = harness.Program{Name: "codex", Title: "Codex", Provider: "OpenAI", Path: "/bin/codex"}
)

func (f *FakeSuggester) Programs() []harness.Program { return f.Installed }

func (f *FakeSuggester) Chosen() (harness.Program, bool) {
	for _, p := range f.Installed {
		if p.Name == f.ChosenName {
			return p, true
		}
	}
	return harness.Program{}, false
}

func (f *FakeSuggester) Choose(name string) error {
	f.Choices = append(f.Choices, name)
	f.ChosenName = name
	return nil
}

func (f *FakeSuggester) Prepare() (harness.Request, error) {
	f.Prepared++
	return f.Request, f.PrepErr
}

func (f *FakeSuggester) Suggest(ctx context.Context, p harness.Program, request harness.Request) (string, error) {
	f.Asked++
	f.Targets = append(f.Targets, p.Name)
	f.Requests = append(f.Requests, request.Text)
	if f.Gate != nil {
		select {
		case <-f.Gate:
		case <-ctx.Done():
			f.Cancelled = true
			return "", ctx.Err()
		}
	}
	return f.Message, f.Err
}

const Suggestion = "Add staging sections\n\nStaged files get their own section."

// Committing returns a model on a list with two staged files and one that is
// not, with claude installed and picked before, which suggests a message.
func Committing(t *testing.T) (*ui.Model, *FakeSource, *FakeSuggester) {
	t.Helper()
	return committing(t, ui.Options{})
}

// CommittingWithAgent is Committing in a pane Herdr opened, with one agent,
// Claude, in its tab.
func CommittingWithAgent(t *testing.T) (*ui.Model, *FakeSource, *FakeSender) {
	t.Helper()
	sender := &FakeSender{TargetList: []herdr.Agent{Claude}}
	m, src, _ := committing(t, ui.Options{Sender: sender})
	return m, src, sender
}

func committing(t *testing.T, opts ui.Options) (*ui.Model, *FakeSource, *FakeSuggester) {
	t.Helper()
	src := StagingSource()
	src.ChangeLists[git.Uncommitted][0].Staged = true // app/model.go
	src.ChangeLists[git.Uncommitted][1].Staged = true // app/view.go
	agent := &FakeSuggester{Installed: []harness.Program{ClaudeProgram, CodexProgram}, ChosenName: "claude",
		Request: harness.Request{Text: "the request", Lines: 312}, Message: Suggestion}
	opts.Suggester = agent
	m := Start(src, opts)
	m.Update(tty.Resize{Width: Wide, Height: 40})
	return m, src, agent
}

// Settle hands the model the result of the job it started, as Run does.
func Settle(t *testing.T, m *ui.Model) {
	t.Helper()
	select {
	case ev := <-m.Events():
		m.Update(ev)
	case <-time.After(5 * time.Second):
		t.Fatal("the job sent no result")
	}
}
