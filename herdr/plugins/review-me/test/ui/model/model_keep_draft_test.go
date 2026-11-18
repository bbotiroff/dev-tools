package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_KeepDraft_ACommentBeingTypedIsKeptWhenThePaneCloses(t *testing.T) {
	for name, closing := range map[string]tty.Event{
		"the pane is closed": tty.Hangup{},
		"ctrl+c":             tty.Key{Rune: 'c', Ctrl: true},
	} {
		m, store, _ := uitest.Reviewing(t)
		uitest.Press(m, "c")
		uitest.Press(m, "half a thought")

		if quit := m.Update(closing); !quit {
			t.Fatalf("%s did not end the program", name)
		}
		if all := store.All(); len(all) != 1 || all[0].Text != "half a thought" {
			t.Errorf("%s: the store holds %+v, want the comment that was being typed", name, all)
		}
	}

	m, store, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	m.Update(tty.Hangup{})
	if len(store.All()) != 0 {
		t.Error("an empty comment box was saved as a comment")
	}

	m, store, _ = uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "original", "enter", "e")
	uitest.Press(m, " plus an edit")
	m.Update(tty.Hangup{})
	if got := uitest.Only(t, store).Text; got != "original plus an edit" {
		t.Errorf("an edit in progress was lost: %q", got)
	}
}

// Closing the pane while the box is open commits nothing.
func TestModel_KeepDraft_ClosingThePaneWithTheBoxOpenCommitsNothing(t *testing.T) {
	m, src, _ := uitest.Committing(t)
	uitest.Press(m, "C", "n", "Unfinished")

	m.Update(tty.Hangup{})

	if len(src.Made) != 0 || src.HooksAsked != 0 {
		t.Errorf("commits %d, hooks asked %d", len(src.Made), src.HooksAsked)
	}
}
