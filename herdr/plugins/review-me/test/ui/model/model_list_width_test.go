package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func longNames() *uitest.FakeSource {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = uitest.Changed(
		"claude/skills/mongodb-schema-design/references/antipattern-unnecessary-collections.md",
		"claude/skills/mongodb-schema-design/references/antipattern-unnecessary-indexes.md",
		"claude/skills/sql-expert/SKILL.md")
	return src
}

// Seen live: in a pane with room to spare, names were cut to fit a list of
// a fixed width ("antipattern-unnecessary-col…"), two of them to the same text.
func TestModel_ListWidth_WidensForLongNamesWhenThePaneHasRoom(t *testing.T) {
	m := uitest.Sized(longNames(), 220)

	uitest.WantDrawn(t, m, 220, "M  antipattern-unnecessary-collections.md", "M  antipattern-unnecessary-indexes.md")
}

// The diff is what the pane is for: the list gives way before it does.
func TestModel_ListWidth_DoesNotGrowPastItsShareOfThePane(t *testing.T) {
	for width, limit := range map[int]int{120: 40, 150: 50, 400: 60} {
		src := longNames()
		src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted],
			git.Change{Status: 'M', Path: "docs/" + strings.Repeat("a-very-long-name-", 8) + ".md"})
		m := uitest.Sized(src, width)

		row := uitest.RowWith(t, m, width, "│")
		if got := len([]rune(row[:strings.Index(row, "│")])); got != limit {
			t.Errorf("in a pane %d wide the list is %d wide, want %d", width, got, limit)
		}
	}
}

func TestModel_ListWidth_AListOfShortNamesKeepsItsUsualWidth(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), 220)

	row := uitest.RowWith(t, m, 220, "│")
	if got := len([]rune(row[:strings.Index(row, "│")])); got != 44 {
		t.Errorf("the list is %d wide, want the usual 44", got)
	}
}
