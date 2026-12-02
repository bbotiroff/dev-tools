package escape_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestStripEscapes_TakesOutColoursTitlesAndOtherSequences(t *testing.T) {
	cases := map[string]struct{ in, want string }{
		"colours":              {"\x1b[31mred\x1b[0m and \x1b[1;32mbold green\x1b[m", "red and bold green"},
		"a window title (OSC)": {"\x1b]0;my title\x07after", "after"},
		"OSC ended by ESC \\":  {"\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\", "link"},
		"a two-byte sequence":  {"a\x1b7b\x1b8c", "abc"},
		"the end of a paste":   {"text\x1b[201~more", "textmore"},
		"plain text":           {"nothing to take out\nat all", "nothing to take out\nat all"},
	}
	for name, c := range cases {
		if got := tty.StripEscapes(c.in); got != c.want {
			t.Errorf("%s: StripEscapes(%q) = %q, want %q", name, c.in, got, c.want)
		}
	}
}

// Other control characters are left for Clean to show.
func TestStripEscapes_LeavesOtherControlCharacters(t *testing.T) {
	if got := tty.StripEscapes("a\tb\x07c\r\n"); got != "a\tb\x07c\r\n" {
		t.Errorf("got %q", got)
	}
}
