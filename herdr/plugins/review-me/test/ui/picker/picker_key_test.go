package picker_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestPicker_Key_TabMarksOneEndOfACommitRange(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})

	uitest.Press(m, "G", "tab", "down", "down", "enter")

	want := git.Scope{Kind: git.Commits, From: strings.Repeat("a", 40), To: strings.Repeat("c", 40)}
	if got := src.Last(); got != want {
		t.Errorf("scope = %+v\nwant    %+v (oldest to newest)", got, want)
	}
	uitest.WantOnScreen(t, m, "aaaaaaa..ccccccc")
}

func TestPicker_Key_BackspaceWidensTheFilterAgain(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})

	uitest.Press(m, "B", "origin/d")
	uitest.WantNotOnScreen(t, m, "origin/main")
	uitest.Press(m, "backspace")
	uitest.WantOnScreen(t, m, "origin/main", "origin/develop")
}

func TestPicker_Key_EscClosesAPickerAndChangesNothing(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})
	asked := len(src.Asked)

	uitest.Press(m, "B", "dev", "esc")

	if len(src.Asked) != asked {
		t.Error("cancelling the picker reloaded the list")
	}
	uitest.WantOnScreen(t, m, "a.go")
}

func TestPicker_Key_LettersTypedInAPickerAreTextNotCommands(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})

	if quit := uitest.Press(m, "B", "q"); quit {
		t.Fatal("typing q into a filter quit the program")
	}
	if quit := uitest.Press(m, "ctrl+c"); !quit {
		t.Error("ctrl+c must quit even while a picker is open")
	}
}
