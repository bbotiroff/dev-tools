package store_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestStore_MarkSent_SentCommentsAreKeptApartAndCanBeCleared(t *testing.T) {
	path := storePath(t)
	s := mustOpen(t, path)
	a := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "sent one"})
	b := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 2, End: 2, Text: "draft"})

	if err := s.MarkSent([]int{a.ID}); err != nil {
		t.Fatal(err)
	}
	s = mustOpen(t, path)
	if unsent := s.Unsent(); len(unsent) != 1 || unsent[0].ID != b.ID {
		t.Errorf("Unsent = %+v, want only the draft", unsent)
	}
	if all := s.All(); len(all) != 2 || !all[0].Sent || all[1].Sent {
		t.Errorf("All = %+v, want the first marked sent", all)
	}

	if err := s.ClearSent(); err != nil {
		t.Fatal(err)
	}
	if all := mustOpen(t, path).All(); len(all) != 1 || all[0].ID != b.ID {
		t.Errorf("after ClearSent the store holds %+v, want only the draft", all)
	}
}
