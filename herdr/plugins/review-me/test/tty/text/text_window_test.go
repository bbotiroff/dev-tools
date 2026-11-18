package text_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Every line of a diff is drawn through Window. A zero-width character has
// to survive that, or accents disappear from what the reviewer reads.
func TestLine_Window_KeepsZeroWidthCharactersWithTheirBase(t *testing.T) {
	accent := u(0x0301)
	line := tty.Text("cafe" + accent + " au lait")

	if got := spansText(line.Window(0).Spans); got != "cafe"+accent+" au lait" {
		t.Errorf("Window(0) = %q, the accent was lost", got)
	}
	if got := spansText(line.Window(2).Spans); got != "fe"+accent+" au lait" {
		t.Errorf("Window(2) = %q", got)
	}
	// Scrolled past the "e": its accent goes with it.
	if got := spansText(line.Window(4).Spans); got != " au lait" {
		t.Errorf("Window(4) = %q, want the accent gone with its letter", got)
	}
	thai := u(0x0E01) + u(0x0E34) + u(0x0E19)
	if got := spansText(tty.Text(thai).Window(0).Spans); got != thai {
		t.Errorf("Window(0) of Thai text = %q, want %q", got, thai)
	}
}

func TestLine_Window_ScrollsTextSideways(t *testing.T) {
	keyword := tty.Style{Bold: true}
	line := tty.Line{Spans: []tty.Span{{Text: "func ", Style: keyword}, {Text: "main() {"}}}
	cases := map[int]string{0: "func main() {", 2: "nc main() {", 5: "main() {", 7: "in() {", 13: "", 99: ""}
	for offset, want := range cases {
		if got := spansText(line.Window(offset).Spans); got != want {
			t.Errorf("Window(%d) = %q, want %q", offset, got, want)
		}
	}
	if got := line.Window(2).Spans[0]; got.Text != "nc " || got.Style != keyword {
		t.Errorf("a partly scrolled span lost its style: %+v", got)
	}
	// Half of a wide character cannot be drawn; a space keeps the columns right.
	if got := spansText(tty.Text("日本語").Window(1).Spans); got != " 本語" {
		t.Errorf("Window through a wide character = %q, want a space then 本語", got)
	}
	if got := spansText(tty.Text("a\tb").Window(2).Spans); got != "   b" {
		t.Errorf("Window counts columns after tabs are expanded: got %q", got)
	}
}
