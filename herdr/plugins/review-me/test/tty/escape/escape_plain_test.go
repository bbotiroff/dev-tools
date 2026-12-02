package escape_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// A program's output arrives in pieces, and a sequence can be cut anywhere:
// fed one byte at a time, the same text is left as fed at once.
func TestEscapes_Plain_ASequenceSplitAcrossWritesIsStillTakenOut(t *testing.T) {
	in := "\x1b[31mred\x1b]0;title\x1b\\ok\x1b[0m"
	var e tty.Escapes
	var got []byte
	for i := 0; i < len(in); i++ {
		if e.Plain(in[i]) {
			got = append(got, in[i])
		}
	}
	if string(got) != "redok" {
		t.Errorf("got %q, want %q", got, "redok")
	}
}
