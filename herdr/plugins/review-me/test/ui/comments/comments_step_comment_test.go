package comments_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_StepComment_NAndShiftNStepThroughComments(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "first", "enter")   // a.go line 1
	uitest.Press(m, "]", "]", "k", "c") // the second change is line 21; one above it
	uitest.Press(m, "second", "enter")  // a.go line 20
	uitest.Press(m, "f", "c")
	uitest.Press(m, "third", "enter") // new.txt line 1
	uitest.Press(m, "F")              // back in a.go, on its first change, line 3

	uitest.Press(m, "n")
	if got := uitest.CursorText(m); got != "\tkeep()" {
		t.Errorf("n went to %q, want the comment on line 20", got)
	}
	uitest.Press(m, "n")
	if got := uitest.CursorText(m); got != "brand new first line" {
		t.Errorf("second n went to %q, want the comment in the next file", got)
	}
	uitest.Press(m, "n")
	if got := uitest.CursorText(m); got != "package a" {
		t.Errorf("n after the last comment went to %q, want it to wrap to the first", got)
	}
	uitest.Press(m, "N")
	if got := uitest.CursorText(m); got != "brand new first line" {
		t.Errorf("N went to %q, want it to wrap to the last", got)
	}
}

func TestModel_StepComment_NVisitsEveryCommentEvenWhenTheyOverlap(t *testing.T) {
	m, _, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "A", "enter") // line 1
	uitest.Press(m, "v", "j", "c")
	uitest.Press(m, "B", "enter") // lines 1-2
	uitest.Press(m, "c")
	uitest.Press(m, "C", "enter") // line 2

	seen := map[string]bool{}
	for i := 0; i < 3; i++ {
		uitest.Press(m, "n")
		c, ok := m.CommentAtCursor()
		if !ok {
			t.Fatalf("after n number %d there is no comment under the cursor", i+1)
		}
		seen[c.Text] = true
	}
	if len(seen) != 3 {
		t.Errorf("three presses of n visited %v, want all of A, B and C", seen)
	}
}

func TestModel_StepComment_NSkipsCommentsOnFilesThatAreNotInTheScope(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)
	uitest.Press(m, "c")
	uitest.Press(m, "on a.go", "enter")
	if _, err := store.Add(review.Comment{Path: "elsewhere.go", Side: review.New, Start: 1, End: 1, Text: "not in this scope"}); err != nil {
		t.Fatal(err)
	}
	uitest.Press(m, "f", "c")
	uitest.Press(m, "on new.txt", "enter")

	seen := map[string]bool{}
	for i := 0; i < 6; i++ {
		uitest.Press(m, "n")
		if c, ok := m.CommentAtCursor(); ok {
			seen[c.Text] = true
		}
	}
	if !seen["on a.go"] || !seen["on new.txt"] {
		t.Errorf("six presses of n visited %v; a comment on a file outside the scope blocked the way", seen)
	}

	uitest.Press(m, "l", "down", "enter") // the list still offers it, and says why it cannot go there
	uitest.WantDrawn(t, m, uitest.Medium, "elsewhere.go", "not among the changes")
}

// n and N go down and up the list, like everything else. Sorted as plain
// paths "app/Makefile" comes before "app/sub/x.go"; in the list the folder
// comes first, so the comment in it does too.
func TestModel_StepComment_NextCommentFollowsTheOrderOfTheList(t *testing.T) {
	src := uitest.NewSource()
	src.ChangeLists[git.Uncommitted] = uitest.Changed("app/Makefile", "app/sub/x.go", "b.go")
	store, _ := review.Open("")
	for _, change := range src.ChangeLists[git.Uncommitted] {
		src.Patches[change.Path] = "@@ -1,1 +1,1 @@\n-old line\n+new line of " + change.Path + "\n"
		uitest.CommentOn(t, store, change.Path)
	}
	m := uitest.Start(src, ui.Options{Comments: store})
	m.Update(tty.Resize{Width: uitest.Wide, Height: 30})

	var visited []string
	for range 4 {
		uitest.Press(m, "n")
		visited = append(visited, m.Changes[m.Cursor].Path)
	}
	if want := []string{"app/sub/x.go", "app/Makefile", "b.go", "app/sub/x.go"}; !reflect.DeepEqual(visited, want) {
		t.Errorf("n visited %v\nwant      %v", visited, want)
	}
	uitest.Press(m, "N")
	if got := m.Changes[m.Cursor].Path; got != "b.go" {
		t.Errorf("N from the first comment went to %q, want the last one in the list", got)
	}
}
