package ui

import (
	"context"
	"io"
	"path/filepath"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// Source is where the pane gets what it shows. The model only ever talks to
// this interface, which is what lets every screen be tested without git.
type Source interface {
	Name() string
	Changes(scope git.Scope) ([]git.Change, error)
	Diff(scope git.Scope, change git.Change) ([]byte, error)
	// WholeDiff is Diff with the whole file around the changes.
	WholeDiff(scope git.Scope, change git.Change) ([]byte, error)
	DefaultBase() (string, error)
	Branches() ([]string, error)
	Log(limit int) ([]git.Commit, error)
	LastTurn() (git.Turn, bool, error)
	// Stage and Unstage change git's index, and nothing else, for the named
	// files. They return the files that were left out, each with the reason.
	Stage(paths []string) ([]git.Refusal, error)
	Unstage(paths []string) ([]git.Refusal, error)
	// CommitStaged records what is staged, running your hooks, and hands out
	// what git and the hooks print as they print it; CommitHooks says which
	// hooks that would run.
	CommitStaged(message, confirmed string, out io.Writer) (git.Committed, error)
	// StagedPrint fingerprints what is staged, so that a commit can be held
	// to what was confirmed.
	StagedPrint() (string, error)
	CommitHooks() (git.HookReport, error)
}

// repoSource reads a real repository. Each call is bounded by the timeout the
// git package applies to every command.
type repoSource struct{ repo *git.Repo }

// NewSource returns the Source for a checkout.
func NewSource(repo *git.Repo) Source { return repoSource{repo} }

func (s repoSource) Name() string { return filepath.Base(s.repo.Root) }

func (s repoSource) Changes(scope git.Scope) ([]git.Change, error) {
	return s.repo.Changes(context.Background(), scope)
}

func (s repoSource) Diff(scope git.Scope, change git.Change) ([]byte, error) {
	return s.repo.Diff(context.Background(), scope, change)
}

func (s repoSource) WholeDiff(scope git.Scope, change git.Change) ([]byte, error) {
	return s.repo.WholeDiff(context.Background(), scope, change)
}

func (s repoSource) DefaultBase() (string, error) { return s.repo.DefaultBase(context.Background()) }

func (s repoSource) Branches() ([]string, error) { return s.repo.Branches(context.Background()) }

func (s repoSource) Log(limit int) ([]git.Commit, error) {
	return s.repo.Log(context.Background(), limit)
}

func (s repoSource) LastTurn() (git.Turn, bool, error) { return s.repo.LastTurn() }

func (s repoSource) CommitStaged(message, confirmed string, out io.Writer) (git.Committed, error) {
	return s.repo.CommitStaged(context.Background(), message, confirmed, out)
}

func (s repoSource) StagedPrint() (string, error) { return s.repo.StagedPrint(context.Background()) }

func (s repoSource) CommitHooks() (git.HookReport, error) {
	return s.repo.CommitHooks(context.Background())
}

func (s repoSource) Stage(paths []string) ([]git.Refusal, error) {
	return s.repo.Stage(context.Background(), paths)
}

func (s repoSource) Unstage(paths []string) ([]git.Refusal, error) {
	return s.repo.Unstage(context.Background(), paths)
}
