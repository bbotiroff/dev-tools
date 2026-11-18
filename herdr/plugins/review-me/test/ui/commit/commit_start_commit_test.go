package commit_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// A commit and its hooks can take a while. The pane keeps drawing, but no
// other key reaches the repository until it is done.
func TestModel_StartCommit_NoKeyActsWhileACommitRuns(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Slow hooks", "enter", "y")
	asked := len(src.Asked)
	before := uitest.CursorRow(m)

	uitest.Press(m, "j", "r", uitest.Space, "u")

	if len(src.Asked) != asked || uitest.CursorRow(m) != before || len(src.StageCalls)+len(src.UnstageCalls) != 0 {
		t.Error("a key acted while the commit ran")
	}
	uitest.WantDrawn(t, m, uitest.Wide, "commit is running")
	close(src.CommitGate)
	uitest.Settle(t, m)
}

// Found by an independent review: nothing was checked after the question.
// Something staged while it was on screen is not committed.
func TestModel_StartCommit_SomethingStagedWhileTheQuestionIsOpenIsNotCommitted(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	uitest.Press(m, "C", "n", "Reviewed change", "enter")
	uitest.WantModal(t, m, "Commit", "2 files as")
	for i := range src.ChangeLists[git.Uncommitted] {
		if src.ChangeLists[git.Uncommitted][i].Path == "main.go" {
			src.ChangeLists[git.Uncommitted][i].Staged = true // staged by someone else, now
		}
	}

	uitest.Press(m, "y")
	uitest.Settle(t, m)

	if len(src.Made) != 0 {
		t.Errorf("committed %q, though what is staged is not what was confirmed", src.Made)
	}
	uitest.WantModal(t, m, "Not committed", "changed after you confirmed it", "Your message is kept")
}

// Found by an independent review: a focus event refreshed the list while a
// commit ran, so the repository was used from two goroutines.
func TestModel_StartCommit_NothingReachesTheRepositoryWhileACommitRuns(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Slow hooks", "enter", "y")
	asked, diffs := len(src.Asked), len(src.DiffAsked)

	m.Update(tty.Focus{In: true})
	m.Update(tty.Focus{In: true})
	m.Update(tty.Resize{Width: uitest.Wide - 1, Height: 40})

	if len(src.Asked) != asked || len(src.DiffAsked) != diffs {
		t.Errorf("the repository was read while the commit ran: %d listings, %d diffs", len(src.Asked)-asked, len(src.DiffAsked)-diffs)
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}

// While the commit runs, a box says what your hooks are running: how many,
// which, and for how long. git itself is not one of them; the title says it.
func TestModel_StartCommit_ShowsWhatTheHooksAreRunning(t *testing.T) {
	programs := &uitest.FakePrograms{}
	programs.Set(
		uitest.TheCommit(200),
		uitest.Process(201, "/bin/sh", ".git/hooks/pre-commit"),
		uitest.Process(202, "node", "/repo/node_modules/.bin/eslint", "--fix", "a.ts"),
	)
	m, src := uitest.Watching(t, programs)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "Running now · 2", "pre-commit hook", "eslint --fix a.ts", "Keys wait until the commit is done.")
	if title, _, _, _, _ := uitest.ModalRows(m); !strings.HasPrefix(title, "Committing 2 files · ") {
		t.Errorf("box title = %q, want it to say what is committed and for how long", title)
	}
	if text := uitest.ModalText(m); strings.Contains(text, "--no-pager") || strings.Contains(text, "--cleanup") {
		t.Errorf("git's own commit is listed as one of the hooks' programs:\n%s", uitest.DrawnText(m, m.Width))
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}

func TestModel_StartCommit_AProgramThatEndsMovesToFinished(t *testing.T) {
	programs := &uitest.FakePrograms{}
	hook := uitest.Process(201, "/bin/sh", ".git/hooks/pre-commit")
	eslint := uitest.Process(202, "node", "/repo/node_modules/.bin/eslint", "--fix", "a.ts")
	prettier := uitest.Process(203, "/repo/node_modules/.bin/prettier", "--write", "a.ts")
	programs.Set(uitest.TheCommit(200), hook, eslint, prettier)
	m, src := uitest.Watching(t, programs)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")
	uitest.WaitModal(t, m, "Running now · 3")

	programs.Set(uitest.TheCommit(200), hook, eslint)

	uitest.WaitModal(t, m, "Running now · 2", "Finished · 1", "prettier --write a.ts")
	close(src.CommitGate)
	uitest.Settle(t, m)
}

func TestModel_StartCommit_ShowsTheLastLinesTheHooksPrinted(t *testing.T) {
	m, src := uitest.Watching(t, &uitest.FakePrograms{})
	src.CommitGate = make(chan struct{})
	for i := 1; i <= 9; i++ {
		src.CommitOutput += "check " + string(rune('0'+i)) + " passed\n"
	}
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "Output", "check 4 passed", "check 9 passed")
	if text := uitest.ModalText(m); strings.Contains(text, "check 3 passed") {
		t.Errorf("the box shows more than the last six lines:\n%s", uitest.DrawnText(m, m.Width))
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}

// Hooks are files an agent can edit. What they print is shown as text: a
// colour, a clipboard write or a carriage return does nothing on screen.
func TestModel_StartCommit_HookOutputCannotMoveTheCursorOrColourTheScreen(t *testing.T) {
	m, src := uitest.Watching(t, &uitest.FakePrograms{})
	src.CommitGate = make(chan struct{})
	src.CommitOutput = "\x1b[31mred text\x1b[0m\n\x1b]52;c;c2VjcmV0\x07after the clipboard\nspinner 1\rspinner 2\rspinner done\n"
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "red text", "after the clipboard", "spinner done")
	drawn := uitest.DrawnText(m, m.Width)
	for _, unwanted := range []string{"\x1b", "␛", "52;c", "spinner 1"} {
		if strings.Contains(drawn, unwanted) {
			t.Errorf("the screen shows %q:\n%s", unwanted, drawn)
		}
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}

// Outside Herdr nothing can say what runs in the pane. The output still shows.
func TestModel_StartCommit_OutsideHerdrShowsOnlyTheOutput(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitGate = make(chan struct{})
	src.CommitOutput = "checking a.ts\n"
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "Which programs are running can only be seen inside Herdr.", "checking a.ts")
	if text := uitest.ModalText(m); strings.Contains(text, "Running now") {
		t.Errorf("the box lists programs it cannot know:\n%s", uitest.DrawnText(m, m.Width))
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}

// If Herdr refuses, the box says so and stops asking. The commit is not
// held up by it.
func TestModel_StartCommit_WhenHerdrRefusesItSaysSoOnceAndTheCommitGoesOn(t *testing.T) {
	programs := &uitest.FakePrograms{Err: errors.New("pane not found")}
	m, src := uitest.Watching(t, programs)
	src.CommitGate = make(chan struct{})
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "Could not ask Herdr what is running: pane not found")
	uitest.Ticks(t, m, 3)
	if calls := programs.Calls(); calls != 1 {
		t.Errorf("Herdr was asked %d times; after it refused it should not be asked again", calls)
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
	if len(src.Made) != 1 {
		t.Errorf("made %d commits, want the one", len(src.Made))
	}
}

// Found in the live check: a progress line rewritten in place with a carriage
// return showed nothing until its last version ended the line. The line shows
// its latest text meanwhile, and a line that ends in "\r\n" is kept.
func TestModel_StartCommit_ALineRewrittenInPlaceShowsItsLatestText(t *testing.T) {
	m, src := uitest.Watching(t, &uitest.FakePrograms{})
	src.CommitGate = make(chan struct{})
	src.CommitOutput = "ended the Windows way\r\ntypecheck: 1/3\rtypecheck: 2/3\r"
	uitest.Press(m, "C", "n", "Lint first", "enter", "y")

	uitest.WaitModal(t, m, "ended the Windows way", "typecheck: 2/3")
	if text := uitest.ModalText(m); strings.Contains(text, "typecheck: 1/3") {
		t.Errorf("an overwritten version of the line still shows:\n%s", uitest.DrawnText(m, m.Width))
	}
	close(src.CommitGate)
	uitest.Settle(t, m)
}
