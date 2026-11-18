package comments_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_EditComment_EEditsAndDDeletes(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "first draft", "enter")

	uitest.Press(m, "e")
	if m.Editor == nil {
		t.Fatal("e did not open the editor on the comment under the cursor")
	}
	uitest.Press(m, ", improved", "enter")
	if got := uitest.Only(t, store).Text; got != "first draft, improved" {
		t.Errorf("after editing, text = %q", got)
	}

	uitest.Press(m, "d")
	uitest.WantDrawn(t, m, uitest.Medium, "Delete")
	uitest.Press(m, "n")
	if len(store.All()) != 1 {
		t.Fatal("answering n deleted the comment")
	}
	uitest.Press(m, "d", "y")
	if len(store.All()) != 0 {
		t.Error("answering y did not delete the comment")
	}
	uitest.WantNotDrawn(t, m, uitest.Medium, "first draft")
}

func TestModel_EditComment_EAndDWithoutACommentDoNothing(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "e", "d", "y")

	if m.Editor != nil || len(store.All()) != 0 {
		t.Error("e or d acted although no comment is under the cursor")
	}
}
