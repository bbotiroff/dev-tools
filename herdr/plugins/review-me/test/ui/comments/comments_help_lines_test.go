package comments_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestHelpLines_QuestionMarkShowsEveryKey(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)

	uitest.Press(m, "?")
	uitest.WantDrawn(t, m, uitest.Medium, "comment", "select", "refresh", "quit")
	uitest.WantNotDrawn(t, m, uitest.Medium, "func renewed()")

	uitest.Press(m, "j") // any key closes it and is not acted on
	uitest.WantDrawn(t, m, uitest.Medium, "func renewed()")
	if got := uitest.CursorText(m); got != "package a" {
		t.Errorf("the key that closed the help also moved the cursor to %q", got)
	}
}

func TestHelpLines_ExplainsStaging(t *testing.T) {
	m := uitest.Sized(uitest.StagingSource(), uitest.Wide)
	m.Update(tty.Resize{Width: uitest.Wide, Height: 45})

	uitest.Press(m, "?")

	uitest.WantDrawn(t, m, uitest.Wide, "Space", "stage", "unstage")
}

func TestHelpLines_ExplainsTheLettersInTheList(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Wide)

	uitest.Press(m, "?")

	uitest.WantDrawn(t, m, uitest.Wide, "A new", "M modified", "D deleted", "R renamed", "U merge conflict")
}
