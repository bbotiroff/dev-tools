package commit_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_AskToCommit_EnterAsksTheFinalQuestionAndYCommits(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Hooks = git.HookReport{Hooks: []git.Hook{{Name: "pre-commit"}, {Name: "commit-msg"}}}
	uitest.Press(m, "C", "y")
	uitest.Settle(t, m)

	uitest.Press(m, "enter")
	uitest.WantModal(t, m, "Commit", `2 files as "Add staging sections"`, "Programs this commit runs pre-commit commit-msg", "y commits")
	if len(src.Made) != 0 {
		t.Fatal("Enter committed without the final y")
	}

	uitest.Press(m, "y")
	uitest.WantDrawn(t, m, uitest.Wide, "Committing")
	uitest.Settle(t, m)

	if len(src.Made) != 1 || src.Made[0] != uitest.Suggestion {
		t.Fatalf("commits = %q, want the message as it was in the box", src.Made)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "Committed abc1234: Add staging sections")
	uitest.WantNotDrawn(t, m, uitest.Wide, "Staged (")
}

// Your hooks run on commit. One that has uncommitted changes may have been
// edited by an agent, and it would run now. The question says so first.
func TestModel_AskToCommit_AChangedHookFileIsWarnedAboutFirst(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Hooks = git.HookReport{Hooks: []git.Hook{{Name: "pre-commit"}}, Changed: []string{".husky/pre-commit"}}
	uitest.Press(m, "C", "n", "Fix it", "enter")

	message := uitest.ModalText(m)
	warning := strings.Index(message, ".husky/pre-commit has changes that are not committed")
	question := strings.Index(message, "y commits")
	if warning < 0 || question < 0 || warning > question {
		t.Errorf("the warning is missing or comes after the question:\n%s", uitest.DrawnText(m, uitest.Wide))
	}
}

// You, or the agent in the tab, may stage more while the message is written.
// If what is staged changed meanwhile, the final question
// is not asked: the list is shown as it is now and the box opens again.
func TestModel_AskToCommit_StagedFilesThatChangedMeanwhileAreShownBeforeAnyCommit(t *testing.T) {
	m, src, agent := uitest.Committing(t)
	agent.Gate = make(chan struct{})
	uitest.Press(m, "C", "y")
	// While the program writes, main.go gets staged as well.
	for i := range src.ChangeLists[git.Uncommitted] {
		if src.ChangeLists[git.Uncommitted][i].Path == "main.go" {
			src.ChangeLists[git.Uncommitted][i].Staged = true
		}
	}
	close(agent.Gate)
	uitest.Settle(t, m)

	uitest.Press(m, "enter")

	if m.Confirm != nil {
		t.Errorf("the final question was asked: %q", m.Confirm.Question)
	}
	if m.Editor == nil || !m.CommitBox || boxText(m) != uitest.Suggestion {
		t.Errorf("the box did not open again with the message (box %q)", boxText(m))
	}
	uitest.WantDrawn(t, m, uitest.Wide, "staged files changed", " Staged (3)")

	uitest.Press(m, "enter")
	uitest.WantModal(t, m, "Commit", "3 files as")
}

// The same when a staged file was changed and staged again: the diff on
// screen is no longer what would be committed.
func TestModel_AskToCommit_AStagedFileChangedMeanwhileIsShownBeforeAnyCommit(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	uitest.Press(m, "C", "n", "Message")
	src.StagedPatches = map[string]string{"app/model.go": "@@ -1,1 +1,1 @@\n-old line\n+changed after you read it\n"}

	uitest.Press(m, "enter")

	if m.Confirm != nil {
		t.Errorf("the final question was asked: %q", m.Confirm.Question)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "staged files changed")
}

// Found by an independent review: a staged file other than the one on
// screen was staged again with new content, and the final question was still
// asked. Now a fingerprint of everything staged decides.
func TestModel_AskToCommit_AnyStagedFileThatChangedMeanwhileIsShownBeforeAnyCommit(t *testing.T) {
	m, src, _ := uitest.Committing(t) // the cursor is on app/model.go
	uitest.Press(m, "C", "n", "Message")
	src.StagedPatches = map[string]string{"app/view.go": "@@ -1,1 +1,1 @@\n-old line\n+staged again with new content\n"}

	uitest.Press(m, "enter")

	if m.Confirm != nil {
		t.Errorf("the final question was asked: %q", m.Confirm.Question)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "staged files changed")
}
