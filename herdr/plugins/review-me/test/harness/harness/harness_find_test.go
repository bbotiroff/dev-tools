package harness_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/harness/harnesstest"
)

func names(programs []harness.Program) []string {
	var out []string
	for _, p := range programs {
		out = append(out, p.Name)
	}
	return out
}

func TestFind_ListsOnlyTheProgramsOnThePath(t *testing.T) {
	dir := t.TempDir()
	path := harnesstest.StandIn(t, dir, "codex", "exit 0")
	t.Setenv("PATH", dir)

	found := harness.Find()

	if len(found) != 1 || found[0].Name != "codex" || found[0].Path != path {
		t.Errorf("found %+v, want codex at %s alone", found, path)
	}
}

func TestFind_ListsClaudeFirst(t *testing.T) {
	dir := t.TempDir()
	harnesstest.StandIn(t, dir, "codex", "exit 0")
	harnesstest.StandIn(t, dir, "claude", "exit 0")
	t.Setenv("PATH", dir)

	if got := names(harness.Find()); len(got) != 2 || got[0] != "claude" || got[1] != "codex" {
		t.Errorf("found %v, want [claude codex]", got)
	}
}

func TestFind_SkipsAFileThatCannotBeRun(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "claude"), []byte("not a program"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "codex"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)

	if got := names(harness.Find()); len(got) != 0 {
		t.Errorf("found %v, want nothing", got)
	}
}

func TestFind_NamesEachProgramAndWhereItSendsTheChanges(t *testing.T) {
	dir := t.TempDir()
	harnesstest.StandIn(t, dir, "claude", "exit 0")
	harnesstest.StandIn(t, dir, "codex", "exit 0")
	t.Setenv("PATH", dir)

	found := harness.Find()

	want := map[string][2]string{"claude": {"Claude Code", "Anthropic"}, "codex": {"Codex", "OpenAI"}}
	for _, p := range found {
		if got := [2]string{p.Title, p.Provider}; got != want[p.Name] {
			t.Errorf("%s: title and provider %v, want %v", p.Name, got, want[p.Name])
		}
	}
	if len(found) != 2 {
		t.Errorf("found %d programs, want 2", len(found))
	}
}
