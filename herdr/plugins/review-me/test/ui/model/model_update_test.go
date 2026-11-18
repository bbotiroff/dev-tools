package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Update_WhileWritingKeysAreTextAndOnlyCtrlCQuits(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")

	if quit := uitest.Press(m, "q ubtg rsx l n"); quit {
		t.Fatal("a letter typed into a comment quit the program")
	}
	m.Update(tty.Paste{Text: " pasted\nline"})
	uitest.Press(m, "enter")
	if got := uitest.Only(t, store).Text; got != "q ubtg rsx l n pasted\nline" {
		t.Errorf("text = %q", got)
	}

	uitest.Press(m, "c")
	if quit := uitest.Press(m, "ctrl+c"); !quit {
		t.Error("ctrl+c must quit even while a comment is being written")
	}
}

func TestModel_Update_RegainingFocusRefreshesAndKeepsThePlace(t *testing.T) {
	src := uitest.NewSource()
	m := uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "j", "enter", "j") // new.txt, second line
	lists := len(src.Asked)

	m.Update(tty.Focus{In: false})
	if len(src.Asked) != lists {
		t.Error("losing focus reloaded the list")
	}
	m.Update(tty.Focus{In: true})

	if len(src.Asked) != lists+1 {
		t.Errorf("regaining focus reloaded the list %d times, want once", len(src.Asked)-lists)
	}
	if got := uitest.CursorText(m); got != "brand new second line" {
		t.Errorf("after the refresh the cursor is on %q, want it to stay put", got)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "+brand new second line")
}

func TestModel_Update_QuitKeysAndHangupEndTheProgram(t *testing.T) {
	for _, ev := range []tty.Event{tty.Key{Rune: 'q'}, tty.Key{Rune: 'c', Ctrl: true}, tty.Hangup{}} {
		if quit := uitest.Start(uitest.NewSource(), ui.Options{}).Update(ev); !quit {
			t.Errorf("Update(%#v) = false, want quit", ev)
		}
	}
	if quit := uitest.Start(uitest.NewSource(), ui.Options{}).Update(tty.Key{Rune: 'j'}); quit {
		t.Error("j quit the program")
	}
}
