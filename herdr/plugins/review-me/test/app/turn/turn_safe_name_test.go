package turn_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSafeName_PaneIDsCannotEscapeTheDataFolder(t *testing.T) {
	f := newHookFixture(t)
	event := `{"event":"pane_agent_status_changed","data":{"pane_id":"../../escape","agent_status":"idle"}}`

	if _, err := f.hook.Handle(ctx, event); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(filepath.Join(f.dataRoot, "agents"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || strings.ContainsAny(entries[0].Name(), "/.") && entries[0].Name() != strings.ReplaceAll(entries[0].Name(), "..", "") {
		t.Errorf("agents folder = %v, want exactly one safely named file", entries)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(f.dataRoot), "escape.json")); err == nil {
		t.Error("a file was written outside the data folder")
	}
}
