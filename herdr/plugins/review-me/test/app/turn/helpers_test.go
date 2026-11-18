package turn_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

var ctx = context.Background()

// fakePanes answers pane.get from a fixed table.
type fakePanes struct {
	panes map[string]herdr.Pane
	err   error
}

func (f fakePanes) PaneGet(paneID string) (herdr.Pane, error) {
	if f.err != nil {
		return herdr.Pane{}, f.err
	}
	pane, ok := f.panes[paneID]
	if !ok {
		return herdr.Pane{}, &herdr.Error{Code: "pane_not_found", Message: paneID}
	}
	return pane, nil
}

func resolved(t *testing.T, dir string) string {
	t.Helper()
	out, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// gitRepo creates a committed repository and returns its directory.
func gitRepo(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	dir := resolved(t, t.TempDir())
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-q", "-b", "main"},
		{"add", "-A"},
		{"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "first"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	return dir
}

// hookFixture is a hook for one agent pane working in a fresh repository.
type hookFixture struct {
	t        *testing.T
	hook     app.TurnHook
	repoDir  string
	dataRoot string
	now      time.Time
}

func newHookFixture(t *testing.T) *hookFixture {
	t.Helper()
	f := &hookFixture{
		t:        t,
		repoDir:  gitRepo(t),
		dataRoot: resolved(t, t.TempDir()),
		now:      time.Date(2026, 11, 11, 9, 0, 0, 0, time.UTC),
	}
	f.hook = app.TurnHook{
		Panes:    fakePanes{panes: map[string]herdr.Pane{"w1:p1": {PaneID: "w1:p1", Cwd: f.repoDir}}},
		DataRoot: f.dataRoot,
		Now:      func() time.Time { return f.now },
	}
	return f
}

// status delivers one agent status change for the pane, a minute after the last.
func (f *hookFixture) status(status string) string {
	f.t.Helper()
	f.now = f.now.Add(time.Minute)
	event := `{"event":"pane_agent_status_changed","data":{"type":"pane_agent_status_changed",` +
		`"pane_id":"w1:p1","workspace_id":"w1","agent":"claude","agent_status":"` + status + `"}}`
	note, err := f.hook.Handle(ctx, event)
	if err != nil {
		f.t.Fatalf("status %s: %v", status, err)
	}
	return note
}

// turn returns the recorded turn, or false.
func (f *hookFixture) turn() (git.Turn, bool) {
	f.t.Helper()
	repo, err := git.Open(ctx, f.repoDir, f.dataRoot)
	if err != nil {
		f.t.Fatal(err)
	}
	turn, ok, err := repo.LastTurn()
	if err != nil {
		f.t.Fatal(err)
	}
	return turn, ok
}
