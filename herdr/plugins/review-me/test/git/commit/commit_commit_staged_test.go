package commit_test

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_CommitStaged_RecordsExactlyWhatIsStaged(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("kept.txt", "changed but not staged\n")
	r.Write("new.txt", "new\n")
	r.Git("add", "edited.txt", "new.txt")

	done, err := repo.CommitStaged(gittest.Ctx, "Change edited and add new\n\nThe body.\n", "", nil)
	if err != nil {
		t.Fatal(err)
	}

	if head := r.Git("rev-parse", "HEAD"); done.Hash != head || done.Subject != "Change edited and add new" {
		t.Errorf("Commit returned %+v, want hash %s and the subject line", done, head)
	}
	if got := r.Git("show", "--name-status", "--format=", "HEAD"); got != "M\tedited.txt\nA\tnew.txt" {
		t.Errorf("the commit holds:\n%s\nwant exactly what was staged", got)
	}
	if got := r.Git("status", "--porcelain"); got != "M kept.txt" {
		t.Errorf("after the commit, status is %q; the unstaged change must be left alone", got)
	}
}

// The message is what the reviewer read and confirmed. git's whitespace
// clean-up only: a line that starts with "#" is kept.
func TestRepo_CommitStaged_KeepsTheMessageAsWritten(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")

	if _, err := repo.CommitStaged(gittest.Ctx, "Fix #42 in the parser\n\n# Not a comment: a heading\n- one point\n\n\n", "", nil); err != nil {
		t.Fatal(err)
	}

	if got := r.Git("log", "-1", "--format=%B"); got != "Fix #42 in the parser\n\n# Not a comment: a heading\n- one point" {
		t.Errorf("the message was stored as %q", got)
	}
}

// A commit message comes from an agent and from what was typed. Control
// characters are never written into it, line breaks and tabs aside.
func TestRepo_CommitStaged_MessagesCarryNoControlCharacters(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")

	if _, err := repo.CommitStaged(gittest.Ctx, "Subject \x1b[31mred\x1b[0m\x07\n\nbody\twith a tab\r\n", "", nil); err != nil {
		t.Fatal(err)
	}

	got := r.Git("log", "-1", "--format=%B")
	for _, c := range got {
		if c < 0x20 && c != '\n' && c != '\t' || c == 0x7f {
			t.Fatalf("the message holds control character %U: %q", c, got)
		}
	}
	if !strings.Contains(got, "body\twith a tab") {
		t.Errorf("the tab was lost: %q", got)
	}
}

func TestRepo_CommitStaged_WorksBeforeTheFirstCommit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("first.txt", "first\n")
	r.Git("add", "first.txt")
	repo := r.Open()
	repo.AllowCommitting()

	done, err := repo.CommitStaged(gittest.Ctx, "First commit", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if head := r.Git("rev-parse", "HEAD"); done.Hash != head {
		t.Errorf("hash %s, HEAD %s", done.Hash, head)
	}
}

// You chose to have your hooks run, as when you commit yourself. This is the
// one git command the plugin runs with hooks on.
func TestRepo_CommitStaged_RunsTheHooksLikeCommittingYourself(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	path, script := gittest.Marker(t)
	for _, hook := range []string{"pre-commit", "commit-msg", "post-commit"} {
		gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", hook), script)
	}

	if _, err := repo.CommitStaged(gittest.Ctx, "With hooks", "", nil); err != nil {
		t.Fatal(err)
	}

	ran, err := os.ReadFile(path)
	if n := strings.Count(string(ran), "ran"); err != nil || n != 3 {
		t.Errorf("hooks ran %d time(s), want 3 (pre-commit, commit-msg, post-commit)", n)
	}
}

func TestRepo_CommitStaged_AHookCanStopTheCommitAndSaysWhy(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	head := r.Git("rev-parse", "HEAD")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'lint: 3 problems in edited.txt'\nexit 1\n")

	_, err := repo.CommitStaged(gittest.Ctx, "Will be stopped", "", nil)

	if err == nil || !strings.Contains(err.Error(), "lint: 3 problems in edited.txt") {
		t.Errorf("err = %v, want the hook's own output in it", err)
	}
	if now := r.Git("rev-parse", "HEAD"); now != head {
		t.Error("a commit was made although the hook refused")
	}
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "edited.txt" {
		t.Errorf("staged is now %q; a refused commit must leave the index alone", staged)
	}
}

// Only the commit runs hooks. Reading and staging, on a handle that is also
// allowed to commit, still run none.
func TestRepo_CommitStaged_OnlyTheCommitRunsHooks(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	path, script := gittest.Marker(t)
	for _, hook := range []string{"post-index-change", "pre-commit", "reference-transaction", "post-checkout"} {
		gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", hook), script)
	}

	gittest.Stage(t, repo, "edited.txt")
	gittest.Unstage(t, repo, "edited.txt")
	if _, err := repo.Changes(gittest.Ctx, git.Scope{Kind: git.Uncommitted}); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.CommitHooks(gittest.Ctx); err != nil {
		t.Fatal(err)
	}

	gittest.AssertNeverRan(t, path, "a hook")
}

func TestRepo_CommitStaged_RefusesAnEmptyMessageAndAnEmptyIndex(t *testing.T) {
	r, repo := gittest.Committable(t)
	head := r.Git("rev-parse", "HEAD")

	if _, err := repo.CommitStaged(gittest.Ctx, "a message", "", nil); err == nil || !strings.Contains(err.Error(), "nothing is staged") {
		t.Errorf("with nothing staged: err = %v", err)
	}
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	if _, err := repo.CommitStaged(gittest.Ctx, "  \n\t\n", "", nil); err == nil || !strings.Contains(err.Error(), "message") {
		t.Errorf("with an empty message: err = %v", err)
	}
	if now := r.Git("rev-parse", "HEAD"); now != head {
		t.Error("a commit was made")
	}
}

// In the middle of a merge, a commit records the merge; in a rebase, it
// changes what the rebase does next. Those are finished with git.
func TestRepo_CommitStaged_RefusesWhileAMergeIsInProgress(t *testing.T) {
	r, repo := gittest.Conflicted(t)
	repo.AllowCommitting()
	r.Write("both.txt", "resolved\n")
	r.Git("add", "both.txt")
	head := r.Git("rev-parse", "HEAD")

	if _, err := repo.CommitStaged(gittest.Ctx, "Resolve", "", nil); err == nil || !strings.Contains(err.Error(), "merge") {
		t.Errorf("err = %v, want a refusal that names the merge", err)
	}
	if now := r.Git("rev-parse", "HEAD"); now != head {
		t.Error("a commit was made")
	}
}

func TestRepo_CommitStaged_ThroughAnIndexThatIsASymlinkIsRefused(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	index := filepath.Join(r.Dir, ".git", "index")
	moved := filepath.Join(gittest.TempDir(t), "index")
	if err := os.Rename(index, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(moved, index); err != nil {
		t.Fatal(err)
	}

	if _, err := repo.CommitStaged(gittest.Ctx, "Through a link", "", nil); err == nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Errorf("err = %v, want a refusal that names the symbolic link", err)
	}
}

// Found by an independent review: what was committed was whatever was staged
// when git ran, not what was confirmed. The pane hands over a fingerprint of
// what it showed; if what is staged is no longer that, nothing is committed.
func TestRepo_CommitStaged_RefusesWhenWhatIsStagedIsNotWhatWasConfirmed(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	confirmed, err := repo.StagedPrint(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	head := r.Git("rev-parse", "HEAD")

	r.Write("edited.txt", "ONE\ntwo\nand more since\n") // same file, new content
	r.Git("add", "edited.txt")

	if _, err := repo.CommitStaged(gittest.Ctx, "Reviewed change", confirmed, nil); !errors.Is(err, git.ErrStagedChanged) {
		t.Errorf("err = %v, want ErrStagedChanged", err)
	}
	if now := r.Git("rev-parse", "HEAD"); now != head {
		t.Error("a commit was made")
	}

	r.Write("secret.txt", "staged by someone else\n")
	r.Git("reset", "-q", "edited.txt")
	r.Git("add", "secret.txt")
	if _, err := repo.CommitStaged(gittest.Ctx, "Reviewed change", confirmed, nil); !errors.Is(err, git.ErrStagedChanged) {
		t.Errorf("with another file staged: err = %v, want ErrStagedChanged", err)
	}
}

// git reads the index again after the pre-commit hook. What a hook or
// another program stages meanwhile is committed; the result says so.
func TestRepo_CommitStaged_SaysWhenWhatWasCommittedDiffersFromWhatWasConfirmed(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Write("other.txt", "slipped in\n")
	r.Git("add", "edited.txt")
	confirmed, _ := repo.StagedPrint(gittest.Ctx)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\ngit add other.txt\n")

	done, err := repo.CommitStaged(gittest.Ctx, "Reviewed change", confirmed, nil)
	if err != nil {
		t.Fatal(err)
	}

	if !reflect.DeepEqual(done.Differs, []string{"other.txt"}) {
		t.Errorf("Differs = %v, want [other.txt]", done.Differs)
	}
}

// Found by an independent review: a post-commit hook that outlived the time
// limit made the pane say "Not committed" about a commit that exists.
func TestRepo_CommitStaged_ACommitMadeBeforeGitWasStoppedIsReportedAsMade(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "post-commit"), "#!/bin/sh\nsleep 5\n")
	git.CommitTimeout = time.Second
	t.Cleanup(func() { git.CommitTimeout = 5 * time.Minute })

	done, err := repo.CommitStaged(gittest.Ctx, "Made in time", "", nil)

	if err != nil {
		t.Fatalf("err = %v, want the commit reported as made", err)
	}
	if head := r.Git("rev-parse", "HEAD"); done.Hash != head || done.Warning == "" {
		t.Errorf("done = %+v, want HEAD %s and a warning that git was stopped", done, head)
	}
}

// Found by an independent review: the commit dropped your environment, so
// GIT_CONFIG_GLOBAL, and with it your name and global hooks, was not used.
// It now runs as when you commit yourself.
func TestRepo_CommitStaged_UsesYourEnvironmentLikeCommittingYourself(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	path, script := gittest.Marker(t)
	hooks := filepath.Join(gittest.TempDir(t), "global-hooks")
	gittest.WriteScript(t, filepath.Join(hooks, "pre-commit"), script)
	global := filepath.Join(gittest.TempDir(t), "gitconfig")
	if err := os.WriteFile(global, []byte("[user]\n\tname = Global Name\n\temail = global@example.com\n[core]\n\thooksPath = "+hooks+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", global)
	for _, name := range []string{"GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(name, "")
		os.Unsetenv(name) // set by nothing, as for most people; t.Setenv puts it back afterwards
	}

	report, err := repo.CommitHooks(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := hookNames(report.Hooks); !reflect.DeepEqual(got, []string{"pre-commit"}) {
		t.Errorf("hooks = %v, want the global pre-commit", got)
	}
	if _, err := repo.CommitStaged(gittest.Ctx, "As me", "", nil); err != nil {
		t.Fatal(err)
	}
	if author := r.Git("log", "-1", "--format=%an <%ae>"); author != "Global Name <global@example.com>" {
		t.Errorf("author = %q, want the one in your global configuration", author)
	}
	if ran, _ := os.ReadFile(path); !strings.Contains(string(ran), "ran") {
		t.Error("the global pre-commit hook did not run")
	}
}

func TestRepo_CommitStaged_MessagesCarryNoInvisibleCharacters(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")

	if _, err := repo.CommitStaged(gittest.Ctx, "Fix the \u202eparser\u200b", "", nil); err != nil {
		t.Fatal(err)
	}
	if got := r.Git("log", "-1", "--format=%B"); strings.ContainsAny(got, "\u202e\u200b") {
		t.Errorf("the message holds a character that draws nothing: %q", got)
	}
}

// What the hooks print reaches the writer while they run, not once git is
// done: the pane shows it as it comes. The hook prints a line, then waits
// for the test to see that line before printing the next.
func TestRepo_CommitStaged_StreamsWhatTheHooksPrintWhileTheyRun(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	goOn := filepath.Join(gittest.TempDir(t), "go-on")
	t.Setenv("REVIEW_ME_TEST_GO_ON", goOn)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"),
		"#!/bin/sh\necho first\nwhile [ ! -f \"$REVIEW_ME_TEST_GO_ON\" ]; do sleep 0.05; done\necho second\n")

	out := &lockedBuffer{}
	result := make(chan error, 1)
	go func() {
		_, err := repo.CommitStaged(gittest.Ctx, "Streamed", "", out)
		result <- err
	}()
	release := func() {
		if err := os.WriteFile(goOn, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	deadline := time.Now().Add(10 * time.Second)
	for !strings.Contains(out.String(), "first") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	seen := out.String()
	release() // the hook finishes either way
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(seen, "first") || strings.Contains(seen, "second") {
		t.Fatalf("while the hook waited the writer held %q; want its first line and not yet its second", seen)
	}
	if got := out.String(); !strings.Contains(got, "second") {
		t.Errorf("after the commit the writer holds %q; want the hook's second line too", got)
	}
}

// The streamed copy takes nothing away from what a refused commit reports.
func TestRepo_CommitStaged_ARefusingHookIsStillReportedInFull(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"),
		"#!/bin/sh\necho 'lint: 3 problems in edited.txt'\necho 'on stderr too' >&2\nexit 1\n")

	out := &lockedBuffer{}
	_, err := repo.CommitStaged(gittest.Ctx, "Will be stopped", "", out)

	var exit *git.ExitError
	if !errors.As(err, &exit) || !strings.Contains(exit.Stderr, "lint: 3 problems in edited.txt") || !strings.Contains(exit.Stderr, "on stderr too") {
		t.Fatalf("err = %v; want an ExitError holding everything the hook printed", err)
	}
	if got := out.String(); !strings.Contains(got, "lint: 3 problems in edited.txt") || !strings.Contains(got, "on stderr too") {
		t.Errorf("the writer holds %q; want both lines as well", got)
	}
}

// A long report keeps its start and, above all, its end, where a hook's
// verdict usually is. What was left out between them is said, on a line of
// its own.
func TestRepo_CommitStaged_ALongRefusalKeepsTheStartAndTheEnd(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	script := "#!/bin/sh\necho 'FIRST LINE'\ni=0\nwhile [ $i -lt 4000 ]; do echo \"middle line $i of a long report from the linter\"; i=$((i+1)); done\necho 'LAST LINE: 3 problems'\nexit 1\n"
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), script)

	_, err := repo.CommitStaged(gittest.Ctx, "Will be stopped", "", nil)

	var exit *git.ExitError
	if !errors.As(err, &exit) {
		t.Fatalf("err = %v, want git's exit", err)
	}
	out := exit.Stderr
	for _, want := range []string{"FIRST LINE", "LAST LINE: 3 problems", " KB left out …\n"} {
		if !strings.Contains(out, want) {
			t.Errorf("the report does not hold %q", want)
		}
	}
	if len(out) > 70<<10 {
		t.Errorf("the report is %d bytes, want about 64 KB", len(out))
	}
	// Whole lines on both sides of the gap.
	before, after, _ := strings.Cut(out, "… ")
	if !strings.HasSuffix(before, "\n") || !strings.HasPrefix(after[strings.Index(after, "\n")+1:], "middle line") {
		t.Errorf("the gap does not sit between whole lines:\n…%s\n[gap]\n%s…", before[len(before)-80:], after[:80])
	}
}

// Colours and rewritten lines are settled before anyone reads the report.
func TestRepo_CommitStaged_ARefusalIsReadWithoutColoursOrRewrittenLines(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"),
		"#!/bin/sh\nprintf '\\033[31merror\\033[0m in edited.txt\\n'\nprintf 'checking 1/2\\rchecking 2/2\\n'\nexit 1\n")

	_, err := repo.CommitStaged(gittest.Ctx, "Will be stopped", "", nil)

	var exit *git.ExitError
	if !errors.As(err, &exit) {
		t.Fatalf("err = %v, want git's exit", err)
	}
	if want := "error in edited.txt\nchecking 2/2\n"; exit.Stderr != want {
		t.Errorf("report = %q, want %q", exit.Stderr, want)
	}
}

// Found while keeping the end of long reports: a commit that went through
// with hooks printing more than 64 KiB came back as "stopped after the
// commit was made".
func TestRepo_CommitStaged_AHookThatPrintsALotDoesNotTurnACommitIntoAWarning(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"),
		"#!/bin/sh\ni=0\nwhile [ $i -lt 4000 ]; do echo \"all good, line $i of a long and happy report\"; i=$((i+1)); done\nexit 0\n")

	done, err := repo.CommitStaged(gittest.Ctx, "Loud but fine", "", nil)

	if err != nil || done.Warning != "" || done.Hash == "" {
		t.Errorf("done = %+v, err = %v; want a commit with no warning", done, err)
	}
}
