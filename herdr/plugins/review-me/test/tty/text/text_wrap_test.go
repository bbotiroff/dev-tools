package text_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestWrap_BreaksAtSpaces(t *testing.T) {
	cases := []struct {
		text  string
		width int
		want  []string
	}{
		{"short", 10, []string{"short"}},
		{"", 10, []string{""}},
		{"the quick brown fox", 10, []string{"the quick", "brown fox"}},
		{"the quick brown fox", 9, []string{"the quick", "brown fox"}},
		{"the quick brown fox", 5, []string{"the", "quick", "brown", "fox"}},
		{"supercalifragilistic", 8, []string{"supercal", "ifragili", "stic"}},
		{"see /a/very/long/path here", 10, []string{"see", "/a/very/lo", "ng/path", "here"}},
		{"日本語 テスト", 6, []string{"日本語", "テスト"}},
		{"anything", 0, []string{"a", "n", "y", "t", "h", "i", "n", "g"}},
	}
	for _, c := range cases {
		got := tty.Wrap(c.text, c.width)
		if strings.Join(got, "|") != strings.Join(c.want, "|") {
			t.Errorf("Wrap(%q, %d) = %q, want %q", c.text, c.width, got, c.want)
		}
		for _, line := range got {
			if c.width > 0 && tty.Width(line) > c.width {
				t.Errorf("Wrap(%q, %d): line %q is %d columns wide", c.text, c.width, line, tty.Width(line))
			}
		}
	}
}
