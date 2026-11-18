package turn_test

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestTurnHook_Handle_FirstWorkingStatusStartsATurn(t *testing.T) {
	f := newHookFixture(t)

	f.status("working")

	turn, ok := f.turn()
	if !ok {
		t.Fatal("no turn was recorded")
	}
	if turn.PaneID != "w1:p1" || !turn.StartedAt.Equal(f.now) {
		t.Errorf("turn = %+v, want pane w1:p1 at %v", turn, f.now)
	}
}

func TestTurnHook_Handle_IdleToWorkingStartsATurn(t *testing.T) {
	f := newHookFixture(t)

	f.status("idle")
	if _, ok := f.turn(); ok {
		t.Fatal("an idle agent must not start a turn")
	}
	f.status("working")

	if _, ok := f.turn(); !ok {
		t.Error("no turn was recorded when the agent started working")
	}
}

func TestTurnHook_Handle_EveryNewTurnReplacesTheLast(t *testing.T) {
	f := newHookFixture(t)

	for _, status := range []string{"working", "idle", "working"} {
		f.status(status)
	}
	if turn, _ := f.turn(); !turn.StartedAt.Equal(f.now) {
		t.Errorf("turn started at %v, want the second turn's start %v", turn.StartedAt, f.now)
	}

	f.status("done")
	f.status("working")
	if turn, _ := f.turn(); !turn.StartedAt.Equal(f.now) {
		t.Errorf("turn started at %v, want the third turn's start %v", turn.StartedAt, f.now)
	}
}

// Approving a permission prompt goes blocked -> working in the middle of a
// turn. That must not move the turn's starting point.
func TestTurnHook_Handle_ApprovingAPermissionPromptDoesNotRestartTheTurn(t *testing.T) {
	f := newHookFixture(t)
	f.status("working")
	started := f.now

	f.status("blocked")
	f.status("working")
	f.status("blocked")
	f.status("working")

	if turn, _ := f.turn(); !turn.StartedAt.Equal(started) {
		t.Errorf("turn started at %v, want it still at %v", turn.StartedAt, started)
	}
}

// Herdr reports "unknown" whenever it briefly cannot classify an agent, also
// between two real states (seen live: idle -> unknown -> working -> unknown).
// It says nothing about the turn, so it must not hide the state before it.
func TestTurnHook_Handle_UnknownInTheMiddleOfATurnDoesNotRestartIt(t *testing.T) {
	f := newHookFixture(t)
	f.status("working")
	started := f.now

	f.status("unknown")
	f.status("working")
	f.status("blocked")
	f.status("unknown")
	f.status("working")

	if turn, _ := f.turn(); !turn.StartedAt.Equal(started) {
		t.Errorf("turn started at %v, want it still at %v", turn.StartedAt, started)
	}
}

func TestTurnHook_Handle_UnknownBetweenIdleAndWorkingStillStartsATurn(t *testing.T) {
	f := newHookFixture(t)
	f.status("working")
	f.status("idle")

	f.status("unknown")
	f.status("working")

	if turn, _ := f.turn(); !turn.StartedAt.Equal(f.now) {
		t.Errorf("turn started at %v, want a new turn at %v", turn.StartedAt, f.now)
	}
}

func TestTurnHook_Handle_RepeatedWorkingStatusDoesNotRestartTheTurn(t *testing.T) {
	f := newHookFixture(t)
	f.status("working")
	started := f.now

	f.status("working")

	if turn, _ := f.turn(); !turn.StartedAt.Equal(started) {
		t.Errorf("turn started at %v, want it still at %v", turn.StartedAt, started)
	}
}

func TestTurnHook_Handle_StatusesOtherThanWorkingNeverStartATurn(t *testing.T) {
	f := newHookFixture(t)
	for _, status := range []string{"idle", "blocked", "done", "unknown", "idle"} {
		f.status(status)
	}
	if _, ok := f.turn(); ok {
		t.Error("a turn was recorded without the agent ever working")
	}
}

func TestTurnHook_Handle_OutsideAGitRepositoryNothingIsRecorded(t *testing.T) {
	f := newHookFixture(t)
	plain := resolved(t, t.TempDir())
	f.hook.Panes = fakePanes{panes: map[string]herdr.Pane{"w1:p1": {PaneID: "w1:p1", Cwd: plain}}}

	note := f.status("working")

	if !strings.Contains(note, "not a git repository") {
		t.Errorf("note = %q, want it to say why nothing was recorded", note)
	}
	if _, err := os.Stat(filepath.Join(f.dataRoot, "repos")); err == nil {
		t.Error("repository data was created for a directory that is not a repository")
	}
}

func TestTurnHook_Handle_APaneWithoutADirectoryIsSkipped(t *testing.T) {
	f := newHookFixture(t)
	f.hook.Panes = fakePanes{panes: map[string]herdr.Pane{"w1:p1": {PaneID: "w1:p1"}}}

	f.status("working") // must not fail

	if _, err := os.Stat(filepath.Join(f.dataRoot, "repos")); err == nil {
		t.Error("repository data was created without a directory")
	}
}

// Found by an independent review: this test used to compare only what
// `git status` prints, which cannot see an object written into .git or a file
// whose timestamp moved. It now compares every file of the checkout.
func TestTurnHook_Handle_NeverTouchesTheRepository(t *testing.T) {
	f := newHookFixture(t)
	if err := os.WriteFile(filepath.Join(f.repoDir, "new.txt"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.repoDir, "a.txt"), []byte("changed since the commit\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Timestamps days old, so a touch cannot hide inside the clock's resolution.
	past := time.Now().Add(-72 * time.Hour)
	err := filepath.WalkDir(f.repoDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		return os.Chtimes(path, past, past)
	})
	if err != nil {
		t.Fatal(err)
	}
	before := fingerprint(t, f.repoDir)

	for _, status := range []string{"working", "blocked", "working", "idle", "working"} {
		f.status(status)
	}
	if _, ok := f.turn(); !ok {
		t.Fatal("no turn was recorded, so the hook did nothing worth checking")
	}

	after := fingerprint(t, f.repoDir)
	for path, was := range before {
		if now, ok := after[path]; !ok {
			t.Errorf("the hook removed %s", path)
		} else if now != was {
			t.Errorf("the hook changed %s\nbefore: %s\nafter:  %s", path, was, now)
		}
	}
	for path := range after {
		if _, ok := before[path]; !ok {
			t.Errorf("the hook created %s", path)
		}
	}
}

// fingerprint records every file under dir, .git included: its mode, its
// content and when it was last modified.
func fingerprint(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, path)
		info, err := d.Info()
		if err != nil {
			return err
		}
		if d.IsDir() {
			out[rel+"/"] = info.Mode().String()
			return nil
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(content)
		out[rel] = info.Mode().String() + " " + hex.EncodeToString(sum[:]) + " " + info.ModTime().Format(time.RFC3339Nano)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestTurnHook_Handle_MalformedEventIsAnError(t *testing.T) {
	f := newHookFixture(t)
	for _, event := range []string{"", "{", `{"event":"pane_agent_status_changed","data":{}}`} {
		if _, err := f.hook.Handle(ctx, event); err == nil {
			t.Errorf("Handle(%q) = nil error, want one", event)
		}
	}
}

func TestTurnHook_Handle_PaneLookupFailureIsAnError(t *testing.T) {
	f := newHookFixture(t)
	f.hook.Panes = fakePanes{err: errors.New("herdr pane.get: read: no response within 5s")}

	event := `{"event":"pane_agent_status_changed","data":{"pane_id":"w1:p1","agent_status":"working"}}`
	if _, err := f.hook.Handle(ctx, event); err == nil {
		t.Error("want an error when Herdr cannot be asked about the pane")
	}
}
