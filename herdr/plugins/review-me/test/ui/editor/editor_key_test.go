package editor_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestEditor_Key_EscInTheEditorKeepsNothing(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "c")
	uitest.Press(m, "never mind", "esc")

	if m.Editor != nil || len(store.All()) != 0 {
		t.Errorf("after esc: editor open = %v, comments = %d", m.Editor != nil, len(store.All()))
	}
	uitest.WantDrawn(t, m, uitest.Medium, "func renewed()") // still in the diff, not back at the list
}

func TestEditor_Key_TypingAndSaving(t *testing.T) {
	e, saved := newTestEditor("")

	if done := edit(e, "why is this here?"); done {
		t.Fatal("typing finished the editor")
	}
	if done := edit(e, "enter"); !done {
		t.Fatal("Enter did not finish the editor")
	}
	if len(*saved) != 1 || (*saved)[0] != "why is this here?" {
		t.Errorf("saved %q", *saved)
	}
}

func TestEditor_Key_EscCancelsAndAnEmptyCommentIsNotSaved(t *testing.T) {
	e, saved := newTestEditor("")
	if done := edit(e, "draft", "esc"); !done || len(*saved) != 0 {
		t.Errorf("esc: done=%v saved=%q, want done and nothing saved", done, *saved)
	}

	e, saved = newTestEditor("")
	if done := edit(e, "   ", "alt+enter", "enter"); !done || len(*saved) != 0 {
		t.Errorf("blank comment: done=%v saved=%q, want done and nothing saved", done, *saved)
	}
}

func TestEditor_Key_LettersAreTextEvenTheOnesThatAreCommandsElsewhere(t *testing.T) {
	e, saved := newTestEditor("")

	edit(e, "quit jk ubtg | s", "enter")

	if got := (*saved)[0]; got != "quit jk ubtg | s" {
		t.Errorf("saved %q", got)
	}
}

func TestEditor_Key_CursorMovement(t *testing.T) {
	e, _ := newTestEditor("one\nlonger line\nend")

	edit(e, "up", "X") // from the end of "end" (col 3) up into "longer line"
	if got := e.Text(); got != "one\nlonXger line\nend" {
		t.Errorf("up keeps the column: got %q", got)
	}
	edit(e, "home", "left", "Y") // left from a line start goes to the end of the line above
	if got := e.Text(); got != "oneY\nlonXger line\nend" {
		t.Errorf("left across a line start: got %q", got)
	}
	edit(e, "right", "Z") // right from a line end goes to the start of the line below
	if got := e.Text(); got != "oneY\nZlonXger line\nend" {
		t.Errorf("right across a line end: got %q", got)
	}
	edit(e, "down", "down", "down", "end", "!", "ctrl+a", "<", "ctrl+e", ">")
	if got := e.Text(); got != "oneY\nZlonXger line\n<end!>" {
		t.Errorf("down, end, ctrl+a, ctrl+e: got %q", got)
	}
	edit(e, "up", "up", "up", "up", "home", "^")
	if got := e.Text(); got != "^oneY\nZlonXger line\n<end!>" {
		t.Errorf("up stops at the first line: got %q", got)
	}
}

func TestEditor_Key_DeletingWordsAndPartsOfALine(t *testing.T) {
	e, _ := newTestEditor("keep these words")
	edit(e, "ctrl+w")
	if got := e.Text(); got != "keep these " {
		t.Errorf("ctrl+w: got %q", got)
	}
	edit(e, "ctrl+w")
	if got := e.Text(); got != "keep " {
		t.Errorf("second ctrl+w: got %q", got)
	}

	e, _ = newTestEditor("left|right")
	edit(e, "left", "left", "left", "left", "left", "ctrl+k")
	if got := e.Text(); got != "left|" {
		t.Errorf("ctrl+k: got %q", got)
	}
	edit(e, "ctrl+u")
	if got := e.Text(); got != "" {
		t.Errorf("ctrl+u: got %q", got)
	}
}
