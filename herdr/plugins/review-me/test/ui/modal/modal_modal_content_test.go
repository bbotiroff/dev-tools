package modal_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_ModalContent_TheFinalQuestionListsTheHooksOnePerLine(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Hooks = git.HookReport{Hooks: []git.Hook{{Name: "pre-commit"}, {Name: "commit-msg"}}}

	uitest.Press(m, "C", "n", "Add staging sections", "enter")

	uitest.WantModal(t, m, "Commit", `2 files as "Add staging sections"`, "Programs this commit runs", "y commits · any other key goes back to the message")
	_, inside, _, _, _ := uitest.ModalRows(m)
	var hooks []string
	for _, line := range inside {
		if name := strings.TrimSpace(line); name == "pre-commit" || name == "commit-msg" {
			hooks = append(hooks, name)
		}
	}
	if strings.Join(hooks, ",") != "pre-commit,commit-msg" {
		t.Errorf("hooks listed on lines of their own: %v, want pre-commit then commit-msg:\n%s", hooks, strings.Join(inside, "\n"))
	}
}

func TestModel_ModalContent_TheWarningComesFirstInTheWarningColour(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Hooks = git.HookReport{Hooks: []git.Hook{{Name: "pre-commit"}}, Changed: []string{".husky/pre-commit"}}

	uitest.Press(m, "C", "n", "Fix it", "enter")

	_, inside, _, _, _ := uitest.ModalRows(m)
	if len(inside) == 0 || !strings.HasPrefix(inside[0], "⚠ .husky/pre-commit has changes") {
		t.Fatalf("the box does not open with the warning:\n%s", strings.Join(inside, "\n"))
	}
	if text := uitest.ModalText(m); strings.Index(text, "pre-commit has changes") > strings.Index(text, `files as "Fix it"`) {
		t.Errorf("the warning comes after the question: %s", text)
	}
	coloured := false
	for _, line := range m.View() {
		for _, span := range line.Spans {
			if strings.Contains(span.Text, "⚠") && span.Style.FG == ui.WarnStyle.FG && span.Style.FG.Set {
				coloured = true
			}
		}
	}
	if !coloured {
		t.Error("the warning is not drawn in the warning colour")
	}
}

func TestModel_ModalContent_EveryQuestionIsABox(t *testing.T) {
	t.Run("send", func(t *testing.T) {
		m, _, _ := uitest.Sending(t, ui.Options{}, "a remark")
		uitest.Press(m, "s")
		uitest.WantModal(t, m, "Send comments", "Send 1 comment to claude (w3:p1)?", "y sends · any other key cancels")
	})
	t.Run("send to an agent in an unknown state", func(t *testing.T) {
		m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
		sender.SendErrs = []error{app.ErrUnknown}
		uitest.Press(m, "s", "y")
		uitest.WantModal(t, m, "Send comments", "cannot tell what claude (w3:p1) is doing", "y sends anyway · any other key cancels")
	})
	t.Run("delete", func(t *testing.T) {
		m, _, _ := uitest.Sending(t, ui.Options{}, "a remark")
		uitest.Press(m, "k", "d")
		uitest.WantModal(t, m, "Delete comment", "Delete this comment?", "y deletes · any other key keeps it")
	})
	t.Run("stage a file in both sections", func(t *testing.T) {
		src := uitest.StagingSource()
		src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go", Staged: true})
		m := uitest.Sized(src, uitest.Wide)
		uitest.GoToRow(t, m, "main.go")
		uitest.Press(m, uitest.Space)
		uitest.WantModal(t, m, "Stage", "main.go has changes staged and changes not staged", "y stages · any other key cancels")
	})
}

// A hook that refuses the commit usually says why over several lines: lint
// errors, failing tests. They are shown line by line, and any key closes the
// box without being acted on.
func TestModel_ModalContent_ARefusingHooksOutputOpensInABox(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.CommitErr = &git.ExitError{Args: []string{"commit"}, Code: 1,
		Stderr: "lint: 3 problems\napp/model.go:12 unused variable\napp/model.go:30 missing return\n"}
	uitest.Press(m, "C", "n", "Keep me", "enter", "y")
	uitest.Settle(t, m)

	uitest.WantModal(t, m, "Not committed", "lint: 3 problems", "app/model.go:12 unused variable", "app/model.go:30 missing return",
		"Your message is kept: press C.", "any key closes this")
	_, inside, _, _, _ := uitest.ModalRows(m)
	separate := 0
	for _, line := range inside {
		if strings.Contains(line, "app/model.go:") {
			separate++
		}
	}
	if separate != 2 {
		t.Errorf("the hook's lines are not shown on lines of their own:\n%s", strings.Join(inside, "\n"))
	}

	before := uitest.CursorRow(m)
	uitest.Press(m, "j")
	if _, _, _, _, open := uitest.ModalRows(m); open {
		t.Error("a key did not close the box")
	}
	if uitest.CursorRow(m) != before {
		t.Error("the key that closed the box also moved the cursor")
	}
}
