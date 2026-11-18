package editor_test

import (
	"testing"
)

func TestNewEditor_EditingAnExistingComment(t *testing.T) {
	e, saved := newTestEditor("old text\nline two")

	edit(e, " more", "enter") // the cursor starts at the end

	if got := (*saved)[0]; got != "old text\nline two more" {
		t.Errorf("saved %q", got)
	}
}
