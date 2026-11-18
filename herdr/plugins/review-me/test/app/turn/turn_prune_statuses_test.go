package turn_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Herdr never reuses a pane id, so without this the folder would grow by one
// file for every pane that ever ran an agent.
func TestPruneStatuses_StatusFilesOfLongGonePanesAreRemoved(t *testing.T) {
	f := newHookFixture(t)
	f.status("idle") // pane w1:p1
	agents := filepath.Join(f.dataRoot, "agents")

	f.now = f.now.Add(13 * time.Hour)
	other := `{"event":"pane_agent_status_changed","data":{"pane_id":"w1:p2","agent_status":"idle"}}`
	if _, err := f.hook.Handle(ctx, other); err != nil {
		t.Fatal(err)
	}

	entries, err := os.ReadDir(agents)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	if len(names) != 1 || names[0] != "w1_p2.json" {
		t.Errorf("agents folder holds %v, want only w1_p2.json", names)
	}
}

func TestPruneStatuses_RecentStatusFilesOfOtherPanesAreKept(t *testing.T) {
	f := newHookFixture(t)
	f.status("idle") // pane w1:p1

	f.now = f.now.Add(time.Hour)
	other := `{"event":"pane_agent_status_changed","data":{"pane_id":"w1:p2","agent_status":"idle"}}`
	if _, err := f.hook.Handle(ctx, other); err != nil {
		t.Fatal(err)
	}

	entries, err := os.ReadDir(filepath.Join(f.dataRoot, "agents"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Errorf("agents folder holds %d files, want both panes' status", len(entries))
	}
}
