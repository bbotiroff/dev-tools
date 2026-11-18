package store_test

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestOpen_CommentsSurviveClosingAndReopening(t *testing.T) {
	path := storePath(t)
	s := mustOpen(t, path)
	first := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 3, End: 5, Snippet: []string{"+x", " y", "-z"}, Text: "why?\nsecond line"})
	second := add(t, s, review.Comment{Path: "b.go", Side: review.Old, Start: 9, End: 9, Snippet: []string{"-gone"}, Text: "keep this"})

	reopened := mustOpen(t, path)

	if got := reopened.All(); !reflect.DeepEqual(got, []review.Comment{first, second}) {
		t.Errorf("reopened store holds %+v\nwant %+v", got, []review.Comment{first, second})
	}
}

func TestOpen_AStoreWithoutAPathLivesInMemory(t *testing.T) {
	s := mustOpen(t, "")
	a := add(t, s, review.Comment{Path: "a.go", Side: review.New, Start: 1, End: 1, Text: "x"})
	if len(s.All()) != 1 || a.ID == 0 {
		t.Errorf("memory store holds %+v", s.All())
	}
}

// A damaged file is reported and left alone: silently starting empty would
// throw away comments that might still be recoverable by hand.
func TestOpen_ADamagedFileIsAnErrorAndIsNotOverwritten(t *testing.T) {
	path := storePath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"comments": [ {"id": 1, "text": "half`), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := review.Open(path); err == nil {
		t.Fatal("want an error for a damaged comments file")
	}
	content, _ := os.ReadFile(path)
	if string(content) != `{"comments": [ {"id": 1, "text": "half` {
		t.Error("the damaged file was modified")
	}
}
