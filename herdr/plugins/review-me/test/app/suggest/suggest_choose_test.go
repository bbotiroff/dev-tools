package suggest_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
)

func installed() []harness.Program { return apptest.Programs }

func TestSuggester_Choose_RemembersTheProgramInTheDataFolder(t *testing.T) {
	data := t.TempDir()
	s := &app.Suggester{DataRoot: data, Find: installed}

	if err := s.Choose("codex"); err != nil {
		t.Fatal(err)
	}

	saved, err := os.ReadFile(filepath.Join(data, "commit-program"))
	if err != nil || string(saved) != "codex\n" {
		t.Errorf("commit-program holds %q (%v), want codex", saved, err)
	}
	// The next pane opened remembers it.
	later := &app.Suggester{DataRoot: data, Find: installed}
	if p, ok := later.Chosen(); !ok || p.Name != "codex" || p.Path != "/bin/codex" {
		t.Errorf("chosen = %+v, %v; want codex as installed", p, ok)
	}
}

func TestSuggester_Choose_RefusesAProgramItDoesNotRun(t *testing.T) {
	data := t.TempDir()
	s := &app.Suggester{DataRoot: data, Find: installed}

	if err := s.Choose("bash"); err == nil {
		t.Error("bash was accepted")
	}
	if _, err := os.Stat(filepath.Join(data, "commit-program")); !os.IsNotExist(err) {
		t.Errorf("commit-program was written: %v", err)
	}
}

// A pane started by hand has no data folder: the choice lasts as long as
// the pane.
func TestSuggester_Choose_KeepsTheChoiceInMemoryOutsideHerdr(t *testing.T) {
	s := &app.Suggester{Find: installed}

	if err := s.Choose("claude"); err != nil {
		t.Fatal(err)
	}

	if p, ok := s.Chosen(); !ok || p.Name != "claude" {
		t.Errorf("chosen = %+v, %v; want claude", p, ok)
	}
	if _, ok := (&app.Suggester{Find: installed}).Chosen(); ok {
		t.Error("another pane knew the choice")
	}
}
