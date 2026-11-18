package suggest_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
)

func remembered(t *testing.T, name string) string {
	t.Helper()
	data := t.TempDir()
	if err := os.WriteFile(filepath.Join(data, "commit-program"), []byte(name+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestSuggester_Chosen_IsNothingBeforeTheFirstChoice(t *testing.T) {
	s := &app.Suggester{DataRoot: t.TempDir(), Find: installed}

	if p, ok := s.Chosen(); ok {
		t.Errorf("chosen = %+v before any choice", p)
	}
}

// Picked once, uninstalled since: you are asked again.
func TestSuggester_Chosen_IsNothingWhenTheProgramIsNoLongerInstalled(t *testing.T) {
	onlyClaude := func() []harness.Program { return apptest.Programs[:1] }
	s := &app.Suggester{DataRoot: remembered(t, "codex"), Find: onlyClaude}

	if p, ok := s.Chosen(); ok {
		t.Errorf("chosen = %+v, but codex is not installed", p)
	}
}

func TestSuggester_Chosen_IgnoresAFileNamingAProgramItDoesNotRun(t *testing.T) {
	bash := []harness.Program{{Name: "bash", Path: "/bin/bash"}}
	s := &app.Suggester{DataRoot: remembered(t, "bash"), Find: func() []harness.Program { return append(installed(), bash...) }}

	if p, ok := s.Chosen(); ok {
		t.Errorf("chosen = %+v", p)
	}
}
