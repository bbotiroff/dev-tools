package model_test

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func manyFiles(n int) []git.Change {
	var changes []git.Change
	for i := 0; i < n; i++ {
		changes = append(changes, git.Change{Status: 'M', Path: fmt.Sprintf("file-%03d.go", i)})
	}
	return changes
}

func TestModel_ListLines_TheListScrollsToKeepTheCursorVisible(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = manyFiles(100)
	m := uitest.Start(src, ui.Options{})

	for i := 0; i < 40; i++ {
		uitest.Press(m, "j")
	}
	uitest.WantOnScreen(t, m, "file-040.go", "41/100")
	uitest.WantNotOnScreen(t, m, "file-000.go")

	uitest.Press(m, "pgdn")
	if m.Cursor <= 40 {
		t.Errorf("cursor = %d after page down from 40", m.Cursor)
	}
	uitest.Press(m, "home")
	uitest.WantOnScreen(t, m, "file-000.go")
	uitest.Press(m, "end")
	uitest.WantOnScreen(t, m, "file-099.go", "100/100")
}

func TestModel_ListLines_TheRowsOfASelectionAreMarked(t *testing.T) {
	m := uitest.Sized(uitest.StagingSource(), uitest.Wide)

	uitest.Press(m, "v", "j")

	marked := map[string]bool{}
	for _, line := range m.View() {
		for _, span := range line.Spans {
			if span.Style.BG == ui.BgCursor || span.Style.Reverse {
				for _, name := range []string{"model.go", "view.go", "notes.md", "main.go"} {
					if strings.Contains(span.Text, name) {
						marked[name] = true
					}
				}
			}
		}
	}
	if want := map[string]bool{"model.go": true, "view.go": true}; !reflect.DeepEqual(marked, want) {
		t.Errorf("marked rows = %v, want %v", marked, want)
	}
}
