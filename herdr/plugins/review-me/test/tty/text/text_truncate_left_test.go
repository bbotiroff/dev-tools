package text_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestTruncateLeft_KeepsTheEndOfTheText(t *testing.T) {
	cases := []struct {
		text  string
		width int
		want  string
	}{
		{"abcdef", 6, "abcdef"},
		{"abcdef", 10, "abcdef"},
		{"abcdef", 4, "…def"},
		{"dir/sub/file.go", 9, "…/file.go"},
		{"日本語", 5, "…本語"},
		{"日本語", 4, "…語"}, // a wide character is never split
		{"abc", 1, "…"},
		{"abc", 0, ""},
		{"a\x1b[2Jb", 3, "…Jb"}, // cleaned first: the ESC is one visible column, not a control
	}
	for _, c := range cases {
		got := tty.TruncateLeft(c.text, c.width)
		if got != c.want {
			t.Errorf("TruncateLeft(%q, %d) = %q, want %q", c.text, c.width, got, c.want)
		}
		if tty.Width(got) > c.width {
			t.Errorf("TruncateLeft(%q, %d) is %d columns wide", c.text, c.width, tty.Width(got))
		}
	}
}
