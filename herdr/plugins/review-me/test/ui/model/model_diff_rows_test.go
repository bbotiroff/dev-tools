package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_DiffRows_ANewCommentIsScrolledIntoView(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	m.Update(tty.Resize{Width: uitest.Medium, Height: 12}) // room for 7 rows of the diff
	uitest.Press(m, "j", "j", "j", "j")                    // "// end of first hunk", the last line that fits
	uitest.WantDrawn(t, m, uitest.Medium, "// end of first hunk")

	uitest.Press(m, "c")
	uitest.Press(m, "FIRST ROW", "alt+enter", "SECOND ROW", "enter")

	uitest.WantDrawn(t, m, uitest.Medium, "// end of first hunk", "FIRST ROW", "SECOND ROW")
}

func TestModel_DiffRows_LongPathsKeepTheFileNameVisible(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'M', Path: "a/very/deeply/nested/directory/structure/that/goes/on/and/on/important_file.go"},
	}
	m := uitest.Start(src, ui.Options{})
	m.Update(tty.Resize{Width: 40, Height: 20})

	for _, line := range m.View() {
		if rendered := line.Render(40); strings.Contains(rendered, "important_file.go") {
			return
		}
	}
	t.Errorf("the file name was cut off:\n%s", uitest.ScreenText(m))
}

// With sections in the list, the same path can be on screen for two
// different diffs. The diff's title says which one it is.
func TestModel_DiffRows_TheDiffSaysWhichPartOfAFileItShows(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go", Staged: true})
	m := uitest.Sized(src, uitest.Wide)

	uitest.GoToRow(t, m, "staged main.go")
	uitest.WantDrawn(t, m, uitest.Wide, "main.go · staged")
	uitest.GoToRow(t, m, "main.go")
	uitest.WantDrawn(t, m, uitest.Wide, "main.go · not staged")

	// With nothing staged there is nothing to tell apart.
	plain := uitest.Sized(uitest.StagingSource(), uitest.Wide)
	uitest.WantNotDrawn(t, plain, uitest.Wide, "· staged", "· not staged")
}

func TestModel_DiffRows_AJumpShowsLinesAboveWhereItLands(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = uitest.WholePatch(300, map[int]string{150: "first change", 280: "second change"})
	m := uitest.Sized(src, uitest.Medium) // 30 rows

	uitest.Press(m, "enter")
	// Not on the bottom row: lines above it for context, and the change itself.
	uitest.WantDrawn(t, m, uitest.Medium, " line 146 ", "+first change", " line 160 ")

	uitest.Press(m, "]")
	uitest.WantDrawn(t, m, uitest.Medium, " line 276 ", "+second change", " line 290 ")

	// Moving line by line still scrolls one line at a time: k past the top
	// puts that line on the top row, with nothing above it.
	uitest.Press(m, "[")
	uitest.WantDrawn(t, m, uitest.Medium, " line 146 ", "+first change")
	uitest.Press(m, "k", "k", "k", "k", "k", "k", "k")
	if got := uitest.CursorText(m); got != "line 143" {
		t.Fatalf("seven k from line 150 landed on %q", got)
	}
	uitest.WantDrawn(t, m, uitest.Medium, " line 143 ")
	uitest.WantNotDrawn(t, m, uitest.Medium, " line 142 ")
}
