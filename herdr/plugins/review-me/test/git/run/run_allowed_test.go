package run_test

import (
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// The fence. In the committing mode exactly one command runs, with exactly
// these arguments. Every other way to commit, and everything else, is refused
// before git is started.
func TestAllowed_OnlyTheOneCommitCommandRunsInTheCommittingMode(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("kept.txt", "changed\n")
	r.Git("add", "edited.txt")
	before := r.State()
	message := []byte("Should not happen\n")

	forbidden := [][]string{
		{"commit"}, {"commit", "-a", "-F", "-"}, {"commit", "--amend", "-F", "-"}, {"commit", "-m", "x"},
		{"commit", "--cleanup=whitespace", "-F", "-", "--", "kept.txt"}, {"commit", "--cleanup=whitespace", "-F", "-", "-a"},
		{"commit", "--cleanup=whitespace", "-F", "-", "--amend"}, {"commit", "--cleanup=whitespace", "-F", "-", "--no-verify"},
		{"commit", "--cleanup=whitespace", "-F", "/etc/passwd"}, {"commit", "--allow-empty", "-F", "-"},
		{"push"}, {"add", "-A"}, {"reset", "--hard"}, {"update-index", "--add", "--remove", "-z", "--stdin"},
		{"rev-parse", "HEAD"}, {"diff"}, {},
	}
	for _, args := range forbidden {
		if _, err := repo.Run(gittest.Ctx, git.Committing, message, args...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("git %v in the committing mode: err = %v, want ErrForbidden", args, err)
		}
	}
	for _, input := range [][]byte{nil, {}} {
		if _, err := repo.Run(gittest.Ctx, git.Committing, input, git.CommitCommand...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("the commit command with no message: err = %v, want ErrForbidden", err)
		}
	}
	for _, m := range []git.Mode{git.ReadOnly, git.Private, git.Staging} {
		if _, err := repo.Run(gittest.Ctx, m, message, git.CommitCommand...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("the commit command in mode %d: err = %v, want ErrForbidden", m, err)
		}
	}
	r.AssertUntouched(before)
}

func TestAllowed_SubcommandsNotOnTheAllowListAreRefused(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	repo := r.Open()
	before := r.State()

	forbidden := [][]string{
		{"fetch"}, {"pull"}, {"push"}, {"clone", "https://example.com/x"}, {"remote", "-v"},
		{"ls-remote"}, {"submodule", "update"}, {"config", "user.name", "x"},
		{"commit", "-m", "x"}, {"checkout", "."}, {"reset", "--hard"}, {"stash"},
		{"apply"}, {"clean", "-fd"}, {"rm", "a.txt"}, {"mv", "a.txt", "b.txt"},
		{"update-ref", "refs/heads/x", "HEAD"}, {"gc"}, {"hash-object", "-w", "a.txt"},
		{"-c", "alias.x=!touch pwned", "x"}, {"--exec-path=/tmp", "status"},
		{},
	}
	for _, args := range forbidden {
		if _, err := repo.Run(gittest.Ctx, git.ReadOnly, nil, args...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("git %v: err = %v, want ErrForbidden", args, err)
		}
	}
	r.AssertUntouched(before)
}

// A writing command can only ever run against the plugin's private index and
// object directory, never against the repository's own.
func TestAllowed_WritingCommandsAreRefusedOutsideASnapshot(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	r.Commit("first")
	r.Write("new.txt", "not staged")
	repo := r.Open()
	before := r.State()

	for _, args := range [][]string{{"add", "-A"}, {"add", "--", "new.txt"}, {"write-tree"}} {
		if _, err := repo.Run(gittest.Ctx, git.ReadOnly, nil, args...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("git %v: err = %v, want ErrForbidden", args, err)
		}
	}
	r.AssertUntouched(before)
}

// The fence. Against the repository's own index exactly two commands can
// run, with exactly these arguments. Everything else is refused before git
// is started, however it is spelled.
func TestAllowed_OnlyTheTwoStagingCommandsRunAgainstTheRealIndex(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("new.txt", "new\n")
	before := r.State()

	forbidden := [][]string{
		{"add", "-A"}, {"add", "."}, {"add", "--", "new.txt"},
		{"add", "--pathspec-from-file=-", "--pathspec-file-nul"},
		{"reset"}, {"reset", "--hard"}, {"reset", "-q", "--", "edited.txt"}, {"reset", "--hard", "HEAD~1"},
		{"reset", "-q", "--no-refresh", "--pathspec-from-file=-", "--pathspec-file-nul"},
		{"commit", "-m", "x"}, {"checkout", "."}, {"restore", "--staged", "."}, {"rm", "--cached", "kept.txt"},
		{"write-tree"}, {"diff"}, {"stash"}, {},
		{"update-index", "--add", "new.txt"}, {"update-index", "--add", "--remove", "-z", "--stdin", "--replace"},
		{"update-index", "--add", "--remove", "--stdin"}, {"update-index", "--refresh"},
		{"update-index", "--really-refresh"}, {"update-index", "--force-remove", "kept.txt"},
		{"update-index", "-z", "--index-info", "--add"}, {"update-index", "--index-info"},
		{"update-index", "--chmod=+x", "kept.txt"}, {"update-index", "--assume-unchanged", "kept.txt"},
	}
	for _, args := range forbidden {
		if _, err := repo.Run(gittest.Ctx, git.Staging, []byte("new.txt\x00"), args...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("git %v in the staging mode: err = %v, want ErrForbidden", args, err)
		}
	}
	// With nothing named there is nothing to do, and a command given nothing
	// may fall back to everything: "git reset" with no names resets it all.
	for _, args := range [][]string{git.StageCommand, git.UnstageCommand} {
		for _, input := range [][]byte{nil, {}} {
			if _, err := repo.Run(gittest.Ctx, git.Staging, input, args...); !errors.Is(err, git.ErrForbidden) {
				t.Errorf("git %v with no names: err = %v, want ErrForbidden", args, err)
			}
		}
	}
	r.AssertUntouched(before)
}

func TestAllowed_TheStagingCommandsAreRefusedInTheOtherModes(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("new.txt", "new\n")
	before := r.State()
	names := []byte("new.txt\x00")

	for _, args := range [][]string{git.StageCommand, git.UnstageCommand, {"add", "--", "new.txt"}, {"reset", "-q", "--", "kept.txt"}} {
		if _, err := repo.Run(gittest.Ctx, git.ReadOnly, names, args...); !errors.Is(err, git.ErrForbidden) {
			t.Errorf("git %v in the read-only mode: err = %v, want ErrForbidden", args, err)
		}
	}
	// In the private mode the same command is a snapshot's writer. Whether or
	// not it gets anywhere there, what it writes is the plugin's own index.
	repo.Run(gittest.Ctx, git.Private, names, git.StageCommand...)
	r.AssertUntouched(before)
}
