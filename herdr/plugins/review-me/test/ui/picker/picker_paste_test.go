package picker_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestPicker_Paste_PastedTextGoesIntoThePickerFilterOnly(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Start(src, ui.Options{})
	asked := len(src.Asked)

	m.Update(tty.Paste{Text: "b"}) // outside a picker a paste is not a keypress
	if len(src.Asked) != asked {
		t.Error("a paste outside a picker acted as a key")
	}

	uitest.Press(m, "B")
	m.Update(tty.Paste{Text: "origin/dev\nelop"})
	uitest.WantOnScreen(t, m, "origin/develop")
	uitest.WantNotOnScreen(t, m, "origin/main")
}
