package text_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestWidth_EmojiAreTwoColumnsWide(t *testing.T) {
	for _, emoji := range []string{"✅", "❌", "🚀", "✨", "⭐", "🟢", "⚡", "🚨", "🔥", "🎉", "👍", "🧪", "🪄", "⏰", "☕", "♿", "⚓", "⛔", "⬛", "🇩"} {
		if got := tty.Width(emoji); got != 2 {
			t.Errorf("Width(%s %U) = %d, want 2", emoji, []rune(emoji)[0], got)
		}
	}
	for _, narrow := range []string{"→", "✓", "│", "…", "▎", "␛", "█", "±", "©", "☐", "♥", "é", "ß"} {
		if got := tty.Width(narrow); got != 1 {
			t.Errorf("Width(%s %U) = %d, want 1", narrow, []rune(narrow)[0], got)
		}
	}
	row := plain(tty.Text("status ✅ done 🚀").Render(20))
	if tty.Width(row) != 20 || !strings.HasSuffix(row, "  ") {
		t.Errorf("a row with emoji is %d columns wide: %q", tty.Width(row), row)
	}
}

func TestWidth_CountsColumnsNotBytes(t *testing.T) {
	cases := map[string]int{
		"":     0,
		"abc":  3,
		"日本":   4,
		"é":   1, // e + combining acute accent
		"😀":    2,
		"a\tb": 6,
		"\x1b": 1, // shown as one placeholder
	}
	for in, want := range cases {
		if got := tty.Width(in); got != want {
			t.Errorf("Width(%q) = %d, want %d", in, got, want)
		}
	}
}
