package editor_test

import (
	"testing"
)

func TestEditor_Paste_InsertsTextAtTheCursor(t *testing.T) {
	e, _ := newTestEditor("ab")
	edit(e, "left")

	e.Paste("X\r\nY\rZ\n")

	if got := e.Text(); got != "aX\nY\nZ\nb" {
		t.Errorf("got %q", got)
	}
	edit(e, "!")
	if got := e.Text(); got != "aX\nY\nZ\n!b" {
		t.Errorf("the cursor is not after the pasted text: got %q", got)
	}
}
