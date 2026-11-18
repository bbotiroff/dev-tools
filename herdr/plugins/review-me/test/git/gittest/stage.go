package gittest

import (
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// Stageable is a repository with one commit, opened the way the pane opens
// it: with staging switched on.
func Stageable(t *testing.T) (*TestRepo, *git.Repo) {
	t.Helper()
	r := NewTestRepo(t)
	r.Write("kept.txt", "kept\n")
	r.Write("edited.txt", "one\ntwo\n")
	r.Commit("first")
	repo := r.Open()
	repo.AllowStaging()
	return r, repo
}

// Listing writes changes as "M path", with "staged " in front of the ones in
// the index.
func Listing(changes []git.Change) []string {
	var out []string
	for _, change := range changes {
		text := string(change.Status) + " " + change.Path
		if change.Staged {
			text = "staged " + text
		}
		out = append(out, text)
	}
	return out
}

func WantListing(t *testing.T, repo *git.Repo, want ...string) {
	t.Helper()
	changes, err := repo.Changes(Ctx, git.Scope{Kind: git.Uncommitted})
	if err != nil {
		t.Fatal(err)
	}
	if got := Listing(changes); !reflect.DeepEqual(got, want) {
		t.Errorf("uncommitted changes:\n  %s\nwant:\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

func Stage(t *testing.T, repo *git.Repo, paths ...string) []git.Refusal {
	t.Helper()
	refused, err := repo.Stage(Ctx, paths)
	if err != nil {
		t.Fatalf("Stage(%q): %v", paths, err)
	}
	return refused
}

func Unstage(t *testing.T, repo *git.Repo, paths ...string) []git.Refusal {
	t.Helper()
	refused, err := repo.Unstage(Ctx, paths)
	if err != nil {
		t.Fatalf("Unstage(%q): %v", paths, err)
	}
	return refused
}

// RunGit runs a fixture command that is allowed to fail.
func RunGit(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// Conflicted leaves both.txt with a merge conflict.
func Conflicted(t *testing.T) (*TestRepo, *git.Repo) {
	t.Helper()
	r := NewTestRepo(t)
	r.Write("both.txt", "base\n")
	r.Commit("base")
	r.Git("checkout", "-q", "-b", "side")
	r.Write("both.txt", "theirs\n")
	r.Commit("side")
	r.Git("checkout", "-q", "main")
	r.Write("both.txt", "ours\n")
	r.Commit("main")
	cmd := []string{"-c", "user.name=Test", "-c", "user.email=test@example.com", "merge", "side"}
	if out, err := RunGit(r.Dir, cmd...); err == nil {
		t.Fatalf("the merge was expected to conflict:\n%s", out)
	}
	repo := r.Open()
	repo.AllowStaging()
	return r, repo
}
