package uitest

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// Reviewing returns a model with the diff of a.go open and focused, in a
// pane where the diff has the whole width, plus its comment store.
//
// a.go's diff, as the cursor walks it:
//
//	package a                          new 1
//	(blank)                            new 2
//	-func old() int { return 1 }       old 3
//	+func renewed() int { return 2 }   new 3
//	// end of first hunk               new 4
//	@@ second hunk
//		keep()                         new 20
//	+	added()                        new 21
//		done()                         new 22
//	}                                  new 23
func Reviewing(t *testing.T) (*ui.Model, *review.Store, *FakeSource) {
	t.Helper()
	store, err := review.Open("")
	if err != nil {
		t.Fatal(err)
	}
	src := NewSource()
	m := Start(src, ui.Options{Comments: store})
	m.Update(tty.Resize{Width: Medium, Height: 40})
	// A diff opens on its first change; these tests start from the first line.
	Press(m, "enter", "home")
	return m, store, src
}

func Only(t *testing.T, store *review.Store) review.Comment {
	t.Helper()
	all := store.All()
	if len(all) != 1 {
		t.Fatalf("the store holds %d comments, want 1: %+v", len(all), all)
	}
	return all[0]
}
