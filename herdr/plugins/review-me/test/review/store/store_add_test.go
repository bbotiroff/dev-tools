package store_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestStore_Add_EveryCommentGetsItsOwnID(t *testing.T) {
	path := storePath(t)
	s := mustOpen(t, path)
	a := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "a"})
	b := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 2, End: 2, Text: "b"})
	if a.ID == 0 || a.ID == b.ID {
		t.Fatalf("ids = %d, %d; want two different non-zero ids", a.ID, b.ID)
	}
	if err := s.Delete(b.ID); err != nil {
		t.Fatal(err)
	}

	// An id is never handed out twice, even across a restart and a deletion.
	c := add(t, mustOpen(t, path), review.Comment{Path: "a.go", Side: review.New, Start: 3, End: 3, Text: "c"})
	if c.ID == a.ID || c.ID == b.ID {
		t.Errorf("new comment got id %d, already used by an earlier one", c.ID)
	}
}
