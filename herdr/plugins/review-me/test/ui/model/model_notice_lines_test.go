package model_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestNoticeLines_NoticesWrapInANarrowPane(t *testing.T) {
	src := uitest.NewSource()
	src.Errs[git.LastTurn] = git.ErrNoTurn
	m := narrowModel(src)

	uitest.Press(m, "t")

	rows := uitest.Drawn(m, uitest.Narrow)
	text := strings.Join(strings.Fields(strings.Join(rows, " ")), " ")
	for _, want := range []string{"No turn recorded yet for this repository.", "each time an agent starts a turn here."} {
		if !strings.Contains(text, want) {
			t.Errorf("the notice was cut off; %q is missing from:\n%s", want, strings.Join(rows, "\n"))
		}
	}
}

func TestNoticeLines_ErrorsWrapInANarrowPane(t *testing.T) {
	src := uitest.NewSource()
	src.Errs[git.Uncommitted] = errors.New("git diff: exit 128: fatal: ambiguous argument: unknown revision or path not in the working tree")
	m := narrowModel(src)

	text := strings.Join(strings.Fields(strings.Join(uitest.Drawn(m, uitest.Narrow), " ")), " ")
	if !strings.Contains(text, "not in the working tree") {
		t.Errorf("the end of the error was cut off:\n%s", strings.Join(uitest.Drawn(m, uitest.Narrow), "\n"))
	}
}
