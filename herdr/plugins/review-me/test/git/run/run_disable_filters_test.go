package run_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// A filter is chosen by .gitattributes, a tracked file. The plugin runs git on
// its own, without anyone approving a command, so it must not let a file in
// the repository decide that a program is run.
func TestRepo_DisableFilters_FilterProgramsNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("plain.txt", "one\n")
	r.Commit("first")

	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-filter")
	gittest.WriteScript(t, program, script)
	r.Git("config", "filter.x.clean", program)
	r.Git("config", "filter.x.smudge", program)
	r.Git("config", "filter.x.required", "true")
	r.Git("config", "filter.with.dots.process", program)
	r.Write(".gitattributes", "*.txt filter=x\n*.bin filter=with.dots\n")
	r.Write("plain.txt", "two\n")
	r.Write("new.txt", "new\n")
	r.Write("data.bin", "bin\n")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	gittest.UseEverything(t, r)

	gittest.AssertNeverRan(t, path, "a filter program")
	changes, err := r.Open().Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	gittest.WantChanges(t, changes, "? .gitattributes", "? data.bin", "? new.txt", "M plain.txt")
}

// Found by an independent review. A filter driver can be given an empty
// name: [filter ""] in the configuration, "filter=" in .gitattributes. It
// was skipped when the drivers were switched off.
func TestRepo_DisableFilters_AFilterDriverWithAnEmptyNameNeverRuns(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("plain.txt", "one\n")
	r.Commit("first")

	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "fake-filter")
	gittest.WriteScript(t, program, script)
	r.Git("config", "filter..clean", program)
	r.Git("config", "filter..smudge", program)
	r.Write(".gitattributes", "*.txt filter=\n")
	r.Write("plain.txt", "two\n")
	r.Write("new.txt", "new\n")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	gittest.UseEverything(t, r)

	gittest.AssertNeverRan(t, path, "a filter program with an empty name")
}

// Found by an independent review. git 2.54 can define hooks in its
// configuration (hook.<name>.command and .event), and pointing the hooks
// folder at /dev/null does not stop those. They ran on every call, from the
// unattended turn hook too.
func TestRepo_DisableFilters_HooksDefinedInTheConfigurationNeverRun(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "two\n")
	r.Write("new.txt", "new\n")
	path, script := gittest.Marker(t)
	program := filepath.Join(gittest.TempDir(t), "config-hook")
	gittest.WriteScript(t, program, script)
	for _, event := range []string{"post-index-change", "pre-commit", "reference-transaction"} {
		name := "x" + strings.ReplaceAll(event, "-", "")
		r.Git("config", "hook."+name+".command", program)
		r.Git("config", "hook."+name+".event", event)
	}
	r.Git("config", "hook.with.dots.command", program)
	r.Git("config", "hook.with.dots.event", "post-index-change")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	gittest.UseEverything(t, r)
	repo := r.Open()
	if _, err := repo.Stage(gittest.Ctx, []string{"a.txt", "new.txt"}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Unstage(gittest.Ctx, []string{"a.txt", "new.txt"}); err != nil {
		t.Fatal(err)
	}

	gittest.AssertNeverRan(t, path, "a hook defined in the configuration")
}
