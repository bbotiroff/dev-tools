package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileDiff_Code_HostileFileContentIsShownNotObeyed(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = "@@ -1 +1 @@\n-x\n+evil \x1b[2J\x1b]0;title\x07 text\u202e\n"
	m := uitest.Sized(src, uitest.Wide)

	for _, row := range uitest.Drawn(m, uitest.Wide) {
		for _, r := range row {
			if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || r == 0x202e {
				t.Fatalf("control character %U reached the screen: %q", r, row)
			}
		}
	}
	uitest.WantDrawn(t, m, uitest.Wide, "evil ␛[2J")
}

// As an editor's diff does: inside a line that was edited, the words that
// changed stand out from the rest of the line.
func TestFileDiff_Code_TheWordsThatChangedInALineStandOut(t *testing.T) {
	for name, width := range map[string]int{"side by side": uitest.Huge, "unified": uitest.Wide} {
		t.Run(name, func(t *testing.T) {
			m := uitest.Sized(uitest.NewSource(), width) // a.go: "func old() int { return 1 }" became "func renewed() int { return 2 }"

			if got := backgroundOf(t, m, "old"); got != ui.BgRemovedStrong {
				t.Errorf("the word that was replaced has background %+v, want the strong red", got)
			}
			if got := backgroundOf(t, m, "renewed"); got != ui.BgAddedStrong {
				t.Errorf("the word that replaced it has background %+v, want the strong green", got)
			}
			if got := backgroundOf(t, m, "1"); got != ui.BgRemovedStrong {
				t.Errorf("the old value has background %+v, want the strong red", got)
			}
			if got := backgroundOf(t, m, "2"); got != ui.BgAddedStrong {
				t.Errorf("the new value has background %+v, want the strong green", got)
			}
		})
	}
}

func TestFileDiff_Code_TheRestOfAnEditedLineKeepsItsOrdinaryColour(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Huge)

	// "func" is the first word of both versions of the edited line, unchanged.
	var seen []tty.Color
	for _, line := range m.View() {
		for _, span := range line.Spans {
			if span.Text == "func" {
				seen = append(seen, span.Style.BG)
			}
		}
	}
	if len(seen) != 2 || seen[0] != ui.BgRemoved || seen[1] != ui.BgAdded {
		t.Errorf("backgrounds of the unchanged word = %+v, want the ordinary red, then the ordinary green", seen)
	}
}

func TestFileDiff_Code_ALineThatWasOnlyAddedHasNoMarkedWords(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Huge)

	// "\tadded()" in the second hunk replaced nothing.
	for _, line := range m.View() {
		for _, span := range line.Spans {
			if span.Style.BG == ui.BgAddedStrong && strings.Contains(span.Text, "added") {
				t.Errorf("a word of a line that replaced nothing is marked: %q", span.Text)
			}
		}
	}
	if got := backgroundOf(t, m, "added"); got != ui.BgAdded {
		t.Errorf("the added line's background is %+v, want the ordinary green", got)
	}
}
