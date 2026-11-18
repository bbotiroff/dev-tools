package text_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestTruncate_CutsTheEndWithAnEllipsis(t *testing.T) {
	cases := []struct {
		text  string
		width int
		want  string
	}{
		{"hi", 8, "hi"},
		{"hello world", 11, "hello world"},
		{"hello world", 8, "hello w…"},
		{"日本語", 5, "日本…"},
		{"日本語", 4, "日…"},
		{"abc", 1, "…"},
		{"abc", 0, ""},
	}
	for _, c := range cases {
		if got := tty.Truncate(c.text, c.width); got != c.want {
			t.Errorf("Truncate(%q, %d) = %q, want %q", c.text, c.width, got, c.want)
		}
	}
}
