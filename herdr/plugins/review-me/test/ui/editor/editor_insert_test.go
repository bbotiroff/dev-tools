package editor_test

import (
	"testing"
)

func TestEditor_Insert_WideAndCombiningCharacters(t *testing.T) {
	e, _ := newTestEditor("")
	edit(e, "日本語", "backspace", "left", "x")
	if got := e.Text(); got != "日x本" {
		t.Errorf("got %q", got)
	}
}
