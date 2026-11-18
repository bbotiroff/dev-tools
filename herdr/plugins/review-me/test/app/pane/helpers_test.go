package pane_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// fakeAPI is a Herdr with a fixed set of panes that records what it was asked to do.
type fakeAPI struct {
	panes      []herdr.Pane
	processes  map[string][]herdr.Process
	processErr map[string]error
	listErr    error

	opened  []herdr.OpenParams
	closed  []string
	focused []string
}

func (f *fakeAPI) PaneList(workspaceID string) ([]herdr.Pane, error) {
	var out []herdr.Pane
	for _, pane := range f.panes {
		if pane.WorkspaceID == workspaceID {
			out = append(out, pane)
		}
	}
	return out, f.listErr
}

func (f *fakeAPI) PaneProcesses(paneID string) ([]herdr.Process, error) {
	return f.processes[paneID], f.processErr[paneID]
}

func (f *fakeAPI) PluginPaneOpen(params herdr.OpenParams) (herdr.Pane, error) {
	f.opened = append(f.opened, params)
	return herdr.Pane{PaneID: "w3:p9"}, nil
}

func (f *fakeAPI) PluginPaneClose(paneID string) error {
	f.closed = append(f.closed, paneID)
	return nil
}

func (f *fakeAPI) PluginPaneFocus(paneID string) error {
	f.focused = append(f.focused, paneID)
	return nil
}

// fixture builds a plugin directory with a real binary file, a workspace with an
// agent pane, and the actions as Herdr would invoke them from that agent pane.
func fixture(t *testing.T) (*fakeAPI, app.Actions, herdr.Process) {
	t.Helper()
	root := t.TempDir()
	self := filepath.Join(root, "bin", "review-me")
	if err := os.MkdirAll(filepath.Dir(self), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(self, []byte("binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	api := &fakeAPI{
		panes: []herdr.Pane{
			{PaneID: "w3:p1", TabID: "w3:t1", WorkspaceID: "w3", Agent: "claude"},
		},
		processes: map[string][]herdr.Process{
			"w3:p1": {{Name: "claude", Argv: []string{"claude"}, Cwd: "/repo"}},
		},
		processErr: map[string]error{},
	}
	actions := app.Actions{
		API:  api,
		Self: self,
		Ctx: herdr.Context{
			PluginID:       "bbotiroff.herdr-review-me",
			WorkspaceID:    "w3",
			TabID:          "w3:t1",
			FocusedPaneID:  "w3:p1",
			FocusedPaneCwd: "/repo",
		},
	}
	// How Herdr reports our pane: the manifest command, run from the plugin directory.
	reviewProcess := herdr.Process{Name: "review-me", Argv: []string{"./bin/review-me", "pane"}, Cwd: root}
	return api, actions, reviewProcess
}

func (f *fakeAPI) addPane(pane herdr.Pane, processes ...herdr.Process) {
	f.panes = append(f.panes, pane)
	f.processes[pane.PaneID] = processes
}
