package styles_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// statusOf returns the letter drawn in front of a file's name in the list,
// and the style it is drawn in.
func statusOf(t *testing.T, m *ui.Model, name string) (string, tty.Style) {
	t.Helper()
	for _, line := range m.View() {
		for i, span := range line.Spans {
			if i > 0 && span.Text == name {
				return strings.TrimSpace(line.Spans[i-1].Text), line.Spans[i-1].Style
			}
		}
	}
	t.Fatalf("%q is not in the list:\n%s", name, strings.Join(uitest.Drawn(m, m.Width), "\n"))
	return "", tty.Style{}
}

// git marks a new file it does not track yet with "?". In the list that read
// like a placeholder, on a screen whose footer offers "? keys", and the same
// file was "A" in every other scope. A new file is "A", tracked or not.
func TestStatusLetter_ANewFileIsListedAsAddedWhetherOrNotGitTracksIt(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'M', Path: "edited.go"},
		{Status: 'A', Path: "staged.go"},
		{Status: '?', Path: "untracked.go"},
	}
	m := uitest.Sized(src, uitest.Wide)

	staged, stagedStyle := statusOf(t, m, "staged.go")
	untracked, untrackedStyle := statusOf(t, m, "untracked.go")
	if staged != "A" || untracked != "A" {
		t.Errorf("the new files are marked %q and %q, want A for both", staged, untracked)
	}
	if untrackedStyle != stagedStyle || untrackedStyle != ui.StatusStyle('A') {
		t.Errorf("the untracked file's letter is drawn as %+v, want the green of an added file %+v", untrackedStyle, stagedStyle)
	}
	uitest.WantNotDrawn(t, m, uitest.Wide, "?  ")
}
