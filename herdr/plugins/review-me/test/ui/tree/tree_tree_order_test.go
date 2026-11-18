package tree_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// As a file explorer does: in each folder, its folders come before its files.
// Sorted as plain paths, "Makefile" and "README.md" would come before "cmd/".
func TestTreeOrder_ListsFoldersBeforeFiles(t *testing.T) {
	wantOutline(t, uitest.Changed("Makefile", "README.md", "cmd/a/run.go", "cmd/b/run.go", "cmd/main.go"), nil,
		"cmd/",
		"  a/",
		"    run.go",
		"  b/",
		"    run.go",
		"  main.go",
		"Makefile",
		"README.md")
}
