package uitest

import (
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// The box redraws four times a second in the pane; tests need not wait that long.
func init() { ui.CommitPollInterval = 5 * time.Millisecond }

// FakePrograms stands in for Herdr's list of what runs in the review pane.
// It answers with whatever was Set last; the commit's watch asks it from
// another goroutine.
type FakePrograms struct {
	mu        sync.Mutex
	processes []herdr.Process
	Err       error
	calls     int
}

// Set changes what runs from now on.
func (f *FakePrograms) Set(processes ...herdr.Process) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.processes = processes
}

func (f *FakePrograms) Running() ([]herdr.Process, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.Err != nil {
		return nil, f.Err
	}
	return append([]herdr.Process(nil), f.processes...), nil
}

// Calls is how many times Herdr was asked.
func (f *FakePrograms) Calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

// Process is a process as Herdr lists it.
func Process(pid int, argv ...string) herdr.Process {
	return herdr.Process{PID: pid, Name: filepath.Base(argv[0]), Argv: argv, Argv0: argv[0]}
}

// TheCommit is git making the commit, as the review pane starts it.
func TheCommit(pid int) herdr.Process {
	return Process(pid, append([]string{"/usr/bin/git", "--no-pager", "-c", "gc.auto=0", "-C", "/repo"}, git.CommitCommand...)...)
}

// Watching is Committing with Herdr there to say what runs in the pane.
func Watching(t *testing.T, programs ui.ProgramLister) (*ui.Model, *FakeSource) {
	t.Helper()
	src := StagingSource()
	src.ChangeLists[git.Uncommitted][0].Staged = true // app/model.go
	src.ChangeLists[git.Uncommitted][1].Staged = true // app/view.go
	agent := &FakeSuggester{Installed: []harness.Program{ClaudeProgram, CodexProgram}, ChosenName: "claude",
		Request: harness.Request{Text: "the request", Lines: 312}, Message: Suggestion}
	m := Start(src, ui.Options{Suggester: agent, Programs: programs})
	m.Update(tty.Resize{Width: Wide, Height: 40})
	return m, src
}

// WaitModal hands the model what the commit's watch reports, as Run does,
// until the box says every one of wants.
func WaitModal(t *testing.T, m *ui.Model, wants ...string) {
	t.Helper()
	says := func() bool {
		text := ModalText(m)
		for _, want := range wants {
			if !strings.Contains(text, want) {
				return false
			}
		}
		return true
	}
	deadline := time.After(5 * time.Second)
	for !says() {
		select {
		case ev := <-m.Progress():
			m.Update(ev)
		case <-deadline:
			t.Fatalf("the box never said %q:\n%s", wants, DrawnText(m, m.Width))
		}
	}
}

// Ticks hands the model n reports of the commit's watch.
func Ticks(t *testing.T, m *ui.Model, n int) {
	t.Helper()
	for range n {
		select {
		case ev := <-m.Progress():
			m.Update(ev)
		case <-time.After(5 * time.Second):
			t.Fatal("the watch reported nothing")
		}
	}
}
