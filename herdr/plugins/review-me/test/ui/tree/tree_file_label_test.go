package tree_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestFileLabel_ARenamedFileIsListedByItsNewNameWithWhereItCameFrom(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{
		{Status: 'R', Path: "pkg/store/new.go", OldPath: "pkg/store/old.go"},
		{Status: 'R', Path: "pkg/store/moved.go", OldPath: "lib/moved.go"},
	}
	m := uitest.Sized(src, uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, "R  old.go → new.go", "R  lib/moved.go → moved.go")
}
