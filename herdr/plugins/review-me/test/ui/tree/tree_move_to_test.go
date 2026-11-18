package tree_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_MoveTo_MovingInTheListGoesOverFoldersAndFiles(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)

	var visited []string
	uitest.Press(m, "home")
	for range 9 {
		visited = append(visited, uitest.ListCursor(m))
		uitest.Press(m, "j")
	}
	want := []string{
		"cmd/tool/", "cmd/tool/main.go",
		"internal/", "internal/app/", "internal/app/pane.go", "internal/app/send.go",
		"internal/ui/", "internal/ui/tree.go",
		"README.md",
	}
	if !reflect.DeepEqual(visited, want) {
		t.Errorf("visited %v\nwant    %v", visited, want)
	}
	uitest.Press(m, "j") // already at the end
	if got := uitest.ListCursor(m); got != "README.md" {
		t.Errorf("j at the end moved to %q", got)
	}
}

// A folder has no diff of its own, so the one on screen stays.
func TestModel_MoveTo_OnAFolderTheDiffOfTheLastFileStays(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)

	uitest.Press(m, "j") // from cmd/tool/main.go down to the folder "internal"

	if got := uitest.ListCursor(m); got != "internal/" {
		t.Fatalf("the cursor is on %q, want the folder", got)
	}
	uitest.WantDrawn(t, m, uitest.Wide, "+new line of cmd/tool/main.go", "1/5 files")
}
