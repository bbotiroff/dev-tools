package programs_test

import (
	"errors"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// fakePanes answers pane.process_info with a fixed list and records which
// pane was asked about.
type fakePanes struct {
	processes []herdr.Process
	err       error
	asked     []string
}

func (f *fakePanes) PaneProcesses(paneID string) ([]herdr.Process, error) {
	f.asked = append(f.asked, paneID)
	return f.processes, f.err
}

// While a commit runs, the pane asks about itself and nothing else: git and
// what its hooks start run in the review pane's own process group.
func TestPrograms_Running_AsksAboutTheReviewPaneOnly(t *testing.T) {
	panes := &fakePanes{}
	programs := app.Programs{API: panes, PaneID: "w3:p2", Self: 100}

	if _, err := programs.Running(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(panes.asked, []string{"w3:p2"}) {
		t.Errorf("asked about %v, want only the review pane w3:p2", panes.asked)
	}
}

// The pane itself is in that group too. It is not one of the programs the
// commit runs.
func TestPrograms_Running_LeavesOutTheReviewPaneItself(t *testing.T) {
	hook := herdr.Process{PID: 201, Name: "bash", Argv: []string{"/bin/sh", ".git/hooks/pre-commit"}}
	git := herdr.Process{PID: 200, Name: "git", Argv: []string{"git", "commit", "--cleanup=whitespace", "-F", "-"}}
	panes := &fakePanes{processes: []herdr.Process{
		hook, git,
		{PID: 100, Name: "review-me", Argv: []string{"/plugin/bin/review-me", "pane"}},
	}}
	programs := app.Programs{API: panes, PaneID: "w3:p2", Self: 100}

	got, err := programs.Running()
	if err != nil {
		t.Fatal(err)
	}
	if want := []herdr.Process{hook, git}; !reflect.DeepEqual(got, want) {
		t.Errorf("running = %+v\nwant      %+v", got, want)
	}
}

func TestPrograms_Running_PassesOnWhatHerdrRefuses(t *testing.T) {
	refused := errors.New("pane not found")
	programs := app.Programs{API: &fakePanes{err: refused}, PaneID: "w3:p2", Self: 100}

	if _, err := programs.Running(); !errors.Is(err, refused) {
		t.Errorf("err = %v, want Herdr's own error", err)
	}
}

// Found in the live check: Go starts git by copying the pane's process, and
// for an instant that copy is still review-me. Herdr can list it then, with
// no argv. It is not one of the hooks' programs either.
func TestPrograms_Running_LeavesOutACopyOfThePaneAboutToStartGit(t *testing.T) {
	hook := herdr.Process{PID: 201, Name: "bash", Argv: []string{"/bin/sh", ".git/hooks/pre-commit"}}
	panes := &fakePanes{processes: []herdr.Process{
		{PID: 300, Name: "review-me"},
		{PID: 301, Name: "review-me", Argv0: "/plugin/bin/review-me"},
		{PID: 302, Name: "review-me", Argv: []string{"/plugin/bin/review-me", "pane"}},
		hook,
	}}
	programs := app.Programs{API: panes, PaneID: "w3:p2", Self: 100, Binary: "/plugin/bin/review-me"}

	got, err := programs.Running()
	if err != nil {
		t.Fatal(err)
	}
	if want := []herdr.Process{hook}; !reflect.DeepEqual(got, want) {
		t.Errorf("running = %+v\nwant      %+v", got, want)
	}
}
