package modal_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// The end of a question, what each key does, is the part that must not be
// cut. In a small pane the body gives way.
func TestModel_ModalBox_TheKeysLineIsKeptInASmallPane(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	src.Hooks = git.HookReport{
		Hooks:   []git.Hook{{Name: "pre-commit"}, {Name: "prepare-commit-msg"}, {Name: "commit-msg"}, {Name: "post-commit"}},
		Changed: []string{".husky/pre-commit", ".husky/commit-msg", ".pre-commit-config.yaml"},
	}
	uitest.Press(m, "C", "n", "A subject long enough to need more than one line in a narrow box", "enter")

	m.Update(tty.Resize{Width: 34, Height: 14})

	if !strings.Contains(uitest.ModalText(m), "y commits") {
		t.Errorf("the keys line was cut:\n%s", uitest.DrawnText(m, 34))
	}
	if rows := m.View(); len(rows) != 14 {
		t.Errorf("view has %d rows, want 14", len(rows))
	}
}
