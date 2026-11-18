package editor_test

import (
	"testing"
)

func TestEditor_JoinWithPrevious_BackspaceAndDeleteJoinLines(t *testing.T) {
	e, _ := newTestEditor("ab\ncd")

	edit(e, "home", "backspace") // at the start of "cd"
	if got := e.Text(); got != "abcd" {
		t.Errorf("backspace at a line start gave %q", got)
	}

	e, _ = newTestEditor("ab\ncd")
	edit(e, "up", "end", "delete")
	if got := e.Text(); got != "abcd" {
		t.Errorf("delete at a line end gave %q", got)
	}

	e, _ = newTestEditor("abc")
	edit(e, "backspace", "left", "delete", "home", "backspace", "delete")
	if got := e.Text(); got != "" {
		t.Errorf("got %q, want everything deleted", got)
	}
	edit(e, "backspace", "delete") // nothing left to delete: must not panic
}
