package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_BodyContent_AWidePaneShowsTheListAndTheSelectedFilesDiffTogether(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "M  a.go", "A  new.txt", "@@ -20,3 +20,4 @@ func later() {", "-func old() int { return 1 }", "+func renewed() int { return 2 }")
	row := uitest.RowWith(t, m, uitest.Wide, "-func old()")
	if !strings.Contains(row, "│") {
		t.Errorf("the list and the diff are not divided: %q", row)
	}
}

func TestModel_BodyContent_ANarrowerPaneShowsOneAtATime(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)
	uitest.WantDrawn(t, m, uitest.Medium, "M  a.go", "A  new.txt")
	uitest.WantNotDrawn(t, m, uitest.Medium, "func renewed()")

	uitest.Press(m, "enter")
	uitest.WantDrawn(t, m, uitest.Medium, "a.go", "+func renewed() int { return 2 }")
	uitest.WantNotDrawn(t, m, uitest.Medium, "new.txt")

	uitest.Press(m, "esc")
	uitest.WantDrawn(t, m, uitest.Medium, "A  new.txt")
	uitest.WantNotDrawn(t, m, uitest.Medium, "func renewed()")
}

func TestModel_BodyContent_AStartupProblemIsShownInsteadOfTheList(t *testing.T) {
	m := ui.New(nil, ui.Options{Version: "0.1.0", Problem: "config.toml: unknown setting: defualt_scope"})
	m.Update(tty.Resize{Width: 80, Height: 20})
	m.Init()

	uitest.WantOnScreen(t, m, "unknown setting: defualt_scope")
	if quit := uitest.Press(m, "j", "b", "t", "g", "B", "G", "r"); quit {
		t.Error("an ordinary key quit the program")
	}
	if quit := uitest.Press(m, "q"); !quit {
		t.Error("q must still quit")
	}
}
