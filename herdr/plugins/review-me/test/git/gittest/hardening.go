package gittest

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// Marker returns the path of a file that a program writes when it runs, and
// the shell script that does so.
func Marker(t *testing.T) (path, script string) {
	t.Helper()
	path = filepath.Join(TempDir(t), "ran")
	return path, "#!/bin/sh\necho ran >> '" + path + "'\ncat\n"
}

func WriteScript(t *testing.T, path, script string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

// UseEverything exercises every operation the plugin performs on a repository.
func UseEverything(t *testing.T, r *TestRepo) {
	t.Helper()
	repo := r.Open()
	if _, err := repo.Snapshot(Ctx); err != nil {
		t.Errorf("Snapshot: %v", err)
	}
	if _, err := repo.StartTurn(Ctx, "w1:p1", time.Now()); err != nil {
		t.Errorf("StartTurn: %v", err)
	}
	head := r.Git("rev-parse", "HEAD")
	for _, scope := range []git.Scope{{Kind: git.Uncommitted}, {Kind: git.Branch, Base: "main"}, {Kind: git.Commits, From: head, To: head}, {Kind: git.LastTurn}} {
		changes, err := repo.Changes(Ctx, scope)
		if err != nil {
			t.Errorf("Changes(%+v): %v", scope, err)
		}
		for _, change := range changes {
			if _, err := repo.Diff(Ctx, scope, change); err != nil && !errors.Is(err, git.ErrTooLarge) {
				t.Errorf("Diff(%+v, %s): %v", scope, change.Path, err)
			}
		}
	}
	for _, stat := range []bool{false, true} {
		if _, err := repo.StagedDiff(Ctx, stat); err != nil {
			t.Errorf("StagedDiff(stat %v): %v", stat, err)
		}
	}
	if _, err := repo.Log(Ctx, 10); err != nil {
		t.Errorf("Log: %v", err)
	}
	if _, err := repo.Branches(Ctx); err != nil {
		t.Errorf("Branches: %v", err)
	}
	if _, err := repo.DefaultBase(Ctx); err != nil {
		t.Errorf("DefaultBase: %v", err)
	}
}

func AssertNeverRan(t *testing.T, markerPath, what string) {
	t.Helper()
	if ran, err := os.ReadFile(markerPath); err == nil {
		t.Errorf("%s was run %d time(s)", what, strings.Count(string(ran), "ran"))
	}
}
