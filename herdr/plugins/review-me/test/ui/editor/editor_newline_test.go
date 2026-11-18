package editor_test

import (
	"testing"
)

func TestEditor_Newline_AltEnterAndCtrlJAddALine(t *testing.T) {
	e, saved := newTestEditor("")

	edit(e, "first", "alt+enter", "second", "ctrl+j", "third", "enter")

	if got := (*saved)[0]; got != "first\nsecond\nthird" {
		t.Errorf("saved %q", got)
	}
}
