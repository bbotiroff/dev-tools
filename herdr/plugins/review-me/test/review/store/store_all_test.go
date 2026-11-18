package store_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestStore_All_IsOrderedByFileThenLine(t *testing.T) {
	s := mustOpen(t, "")
	add(t, s, review.Comment{Path: "b.go", Side: review.New, Start: 1, End: 1, Text: "3"})
	add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 20, End: 22, Text: "2"})
	add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 4, End: 4, Text: "1"})

	var order string
	for _, c := range s.All() {
		order += c.Text
	}
	if order != "123" {
		t.Errorf("order = %q, want 123", order)
	}
	if got := s.For("a.go"); len(got) != 2 || got[0].Text != "1" {
		t.Errorf("For(a.go) = %+v", got)
	}
}

func TestStore_All_CallersCannotChangeStoredCommentsBehindTheStoresBack(t *testing.T) {
	s := mustOpen(t, "")
	add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Snippet: []string{"+one"}, Text: "x"})

	got := s.All()
	got[0].Text = "changed"
	got[0].Snippet[0] = "changed"

	if again := s.All(); again[0].Text != "x" || again[0].Snippet[0] != "+one" {
		t.Errorf("stored comment was changed through a returned copy: %+v", again[0])
	}
}
