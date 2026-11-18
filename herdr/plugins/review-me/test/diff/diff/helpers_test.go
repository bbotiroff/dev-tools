package diff_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
)

func parse(t *testing.T, patch string) diff.File {
	t.Helper()
	f, err := diff.Parse([]byte(patch))
	if err != nil {
		t.Fatalf("Parse: %v\n%s", err, patch)
	}
	return f
}
