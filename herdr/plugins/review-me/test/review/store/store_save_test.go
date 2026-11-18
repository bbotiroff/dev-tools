package store_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestStore_Save_TheFileIsPrivateAndNeverHalfWritten(t *testing.T) {
	path := storePath(t)
	s := mustOpen(t, path)
	add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "x"})

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("comments file mode = %v, want 0600", info.Mode().Perm())
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Errorf("the folder holds %d files after a save, want only comments.json (no leftover temp file)", len(entries))
	}
}
