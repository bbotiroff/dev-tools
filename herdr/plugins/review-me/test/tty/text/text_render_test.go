package text_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestLine_Render_KeepsAccentsAndCountsThemAsNoWidth(t *testing.T) {
	text := "cafe" + u(0x0301)
	got := plain(tty.Text(text).Render(6))
	if got != text+"  " {
		t.Errorf("Render = %q, want the word, its accent, and two columns of padding", got)
	}
}

func TestLine_Render_PadsToExactWidth(t *testing.T) {
	if got := plain(tty.Text("hi").Render(5)); got != "hi   " {
		t.Errorf("got %q", got)
	}
}

func TestLine_Render_TruncatesWithEllipsis(t *testing.T) {
	if got := plain(tty.Text("hello world").Render(8)); got != "hello w…" {
		t.Errorf("got %q", got)
	}
	if got := plain(tty.Text("exact").Render(5)); got != "exact" {
		t.Errorf("text that fits must not be truncated, got %q", got)
	}
}

func TestLine_Render_NeverSplitsAWideCharacter(t *testing.T) {
	for width, want := range map[int]string{5: "日本…", 4: "日… ", 6: "日本語"} {
		got := plain(tty.Text("日本語").Render(width))
		if got != want {
			t.Errorf("width %d: got %q, want %q", width, got, want)
		}
		if tty.Width(got) != width {
			t.Errorf("width %d: rendered %d columns", width, tty.Width(got))
		}
	}
}

func TestLine_Render_ZeroOrNegativeWidthIsEmpty(t *testing.T) {
	if got := tty.Text("hi").Render(0); got != "" {
		t.Errorf("width 0: got %q", got)
	}
	if got := tty.Text("hi").Render(-3); got != "" {
		t.Errorf("width -3: got %q", got)
	}
}

func TestLine_Render_EmitsStylesAndEndsWithReset(t *testing.T) {
	line := tty.Line{Spans: []tty.Span{
		{Text: "a", Style: tty.Style{Bold: true}},
		{Text: "b", Style: tty.Style{FG: tty.RGB(1, 2, 3)}},
		{Text: "c", Style: tty.Style{BG: tty.RGB(4, 5, 6), Reverse: true, Faint: true, Underline: true}},
	}}
	got := line.Render(3)
	for _, want := range []string{"\x1b[0;1ma", "\x1b[0;38;2;1;2;3mb", "\x1b[0;2;4;7;48;2;4;5;6mc"} {
		if !strings.Contains(got, want) {
			t.Errorf("rendered %q does not contain %q", got, want)
		}
	}
	if !strings.HasSuffix(got, "\x1b[0m") {
		t.Errorf("rendered %q must end with a reset", got)
	}
}

func TestLine_Render_FillStylesThePadding(t *testing.T) {
	line := tty.Line{Spans: []tty.Span{{Text: "a"}}, Fill: tty.Style{BG: tty.RGB(9, 9, 9)}}
	got := line.Render(3)
	if !strings.Contains(got, "\x1b[0;48;2;9;9;9m  ") {
		t.Errorf("padding is not drawn in the fill style: %q", got)
	}
}

// Whatever text reaches the screen, the only escape sequences in the output
// are the colour sequences Render itself wrote.
func TestLine_Render_NeverEmitsControlCharactersFromItsInput(t *testing.T) {
	hostile := []string{
		"x\x1b[2Jy",                  // clear screen
		"\x1b]0;title\x07",           // set window title
		"\x1b[201~\r",                // end a bracketed paste, then Enter
		"\x9b31m",                    // 8-bit CSI
		"a\x00b\x08c\x7f",            // NUL, backspace, DEL
		"line1\nline2\rline3",        // newlines must not move the cursor
		"\x1bP+q544e\x1b\\",          // DCS query
		"\x1b[?1049l\x1b[?25h",       // leave alt screen, show cursor
		"\xff\xfe invalid utf8 \x1b", // invalid UTF-8 with a trailing ESC
	}
	for _, text := range hostile {
		for _, width := range []int{3, 10, 80} {
			rendered := tty.Line{Spans: []tty.Span{{Text: text, Style: tty.Style{Bold: true}}}}.Render(width)
			for _, r := range plain(rendered) {
				if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) {
					t.Errorf("Render(%q, %d) let control character %U through: %q", text, width, r, rendered)
				}
			}
			if got := tty.Width(plain(rendered)); got != width {
				t.Errorf("Render(%q, %d) is %d columns wide", text, width, got)
			}
		}
	}
}
