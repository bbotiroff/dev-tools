package store_test

import (
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func storePath(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "data", "repos", "abc", "comments.json")
}

func mustOpen(t *testing.T, path string) *review.Store {
	t.Helper()
	s, err := review.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func add(t *testing.T, s *review.Store, c review.Comment) review.Comment {
	t.Helper()
	saved, err := s.Add(c)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}
