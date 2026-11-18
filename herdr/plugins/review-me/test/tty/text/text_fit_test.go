package text_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Fit is what lets two things share a row: each is cut or padded to its own
// width first, and the results are simply joined.
func TestLine_Fit_ReturnsExactlyTheRequestedWidth(t *testing.T) {
	bold := tty.Style{Bold: true}
	fill := tty.Style{BG: tty.RGB(1, 1, 1)}
	line := tty.Line{Spans: []tty.Span{{Text: "ab", Style: bold}, {Text: "cdef"}}, Fill: fill}

	padded := line.Fit(9)
	if got := spansText(padded); got != "abcdef   " {
		t.Errorf("padded text = %q", got)
	}
	if last := padded[len(padded)-1]; last.Text != "   " || last.Style != fill {
		t.Errorf("padding = %+v, want three spaces in the fill style", last)
	}
	if padded[0].Style != bold {
		t.Errorf("first span lost its style: %+v", padded[0])
	}

	cut := line.Fit(4)
	if got := spansText(cut); got != "abc…" {
		t.Errorf("cut text = %q, want abc…", got)
	}
	if got := line.Fit(0); len(got) != 0 {
		t.Errorf("width 0 gave %+v", got)
	}
	for _, width := range []int{1, 2, 3, 5, 6, 7, 40} {
		if got := tty.Width(spansText(line.Fit(width))); got != width {
			t.Errorf("Fit(%d) is %d columns wide", width, got)
		}
	}
}

func TestLine_Fit_CleansItsText(t *testing.T) {
	got := spansText(tty.Line{Spans: []tty.Span{{Text: "a\x1b[2Jb\tc"}}}.Fit(12))
	if got != "a␛[2Jb    c " {
		t.Errorf("got %q", got)
	}
}

func TestLine_Fit_CellsJoinedSideBySideStayAligned(t *testing.T) {
	left := tty.Line{Spans: []tty.Span{{Text: "a long file name.go"}}}.Fit(10)
	right := tty.Line{Spans: []tty.Span{{Text: "日本語のコード"}}}.Fit(9)
	row := tty.Line{Spans: append(append(left, tty.Span{Text: "│"}), right...)}

	if got := plain(row.Render(20)); tty.Width(got) != 20 || !strings.Contains(got, "│") {
		t.Errorf("row = %q (%d columns)", got, tty.Width(got))
	}
	if got := strings.Index(plain(row.Render(20)), "│"); got != len("a long fi…") {
		t.Errorf("the divider is at byte %d, so the left cell is not 10 columns", got)
	}
}
