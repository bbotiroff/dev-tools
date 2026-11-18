package store_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestStore_Update_ThenDelete(t *testing.T) {
	path := storePath(t)
	s := mustOpen(t, path)
	a := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "first draft"})
	b := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 2, End: 2, Text: "stays"})

	if err := s.Update(a.ID, "second draft"); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(b.ID); err != nil {
		t.Fatal(err)
	}

	got := mustOpen(t, path).All()
	if len(got) != 1 || got[0].ID != a.ID || got[0].Text != "second draft" {
		t.Errorf("store holds %+v, want only the edited comment", got)
	}
	if err := s.Update(999, "x"); err == nil {
		t.Error("updating a comment that does not exist must fail")
	}
	if err := s.Delete(999); err == nil {
		t.Error("deleting a comment that does not exist must fail")
	}
}

// Found by an independent review: an edited comment kept its "sent" mark, so
// the new text never reached the agent.
func TestStore_Update_EditingASentCommentMakesItUnsentAgain(t *testing.T) {
	s := mustOpen(t, "")
	c := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "first version"})
	if err := s.MarkSent([]int{c.ID}); err != nil {
		t.Fatal(err)
	}

	if err := s.Update(c.ID, "second version"); err != nil {
		t.Fatal(err)
	}

	if unsent := s.Unsent(); len(unsent) != 1 || unsent[0].Text != "second version" {
		t.Errorf("Unsent = %+v, want the edited comment to be sendable again", unsent)
	}
}
