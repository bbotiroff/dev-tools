package model_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_SelectFile_NextAndPreviousFileFollowTheOrderOfTheList(t *testing.T) {
	m := uitest.Sized(uitest.NestedSource(), uitest.Wide)
	uitest.Press(m, "enter")

	var visited []string
	for range 5 {
		visited = append(visited, uitest.ListCursor(m))
		uitest.Press(m, "f")
	}
	want := []string{"cmd/tool/main.go", "internal/app/pane.go", "internal/app/send.go", "internal/ui/tree.go", "README.md"}
	if !reflect.DeepEqual(visited, want) {
		t.Errorf("f visited %v\nwant      %v", visited, want)
	}
	uitest.Press(m, "F")
	if got := uitest.ListCursor(m); got != "internal/ui/tree.go" {
		t.Errorf("F went to %q", got)
	}
}
