package diff_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// patchOf returns the diff of one path in a scope, found through the list the
// way the pane does it.
func patchOf(t *testing.T, repo *git.Repo, scope git.Scope, path string) string {
	t.Helper()
	changes, err := repo.Changes(gittest.Ctx, scope)
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range changes {
		if change.Path == path {
			patch, err := repo.Diff(gittest.Ctx, scope, change)
			if err != nil {
				t.Fatalf("Diff(%q): %v", path, err)
			}
			return string(patch)
		}
	}
	t.Fatalf("%q is not among the changes: %s", path, gittest.ChangesText(changes))
	return ""
}

func wantLines(t *testing.T, patch string, lines ...string) {
	t.Helper()
	for _, line := range lines {
		if !strings.Contains("\n"+patch, "\n"+line+"\n") {
			t.Errorf("diff has no line %q:\n%s", line, patch)
		}
	}
}

func unwantedText(t *testing.T, patch string, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if strings.Contains(patch, text) {
			t.Errorf("diff contains %q:\n%s", text, patch)
		}
	}
}
