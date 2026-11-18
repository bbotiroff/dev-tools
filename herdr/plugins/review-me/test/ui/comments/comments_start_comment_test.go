package comments_test

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_StartComment_COnALineCommentsOnThatLine(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "j", "j", "j", "c")
	uitest.Press(m, "rename this", "enter")

	got := uitest.Only(t, store)
	want := review.Comment{
		ID: got.ID, Path: "a.go", Side: review.New, Start: 3, End: 3,
		Snippet: []string{"+func renewed() int { return 2 }"}, Text: "rename this",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("comment = %+v\nwant      %+v", got, want)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "rename this", "line 3")
}

func TestModel_StartComment_VSelectsARangeAndCCommentsOnAllOfIt(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "v", "j", "j", "j", "c")
	uitest.Press(m, "why the change?", "enter")

	got := uitest.Only(t, store)
	if got.Side != review.New || got.Start != 1 || got.End != 3 {
		t.Errorf("comment is on %s %d-%d, want new 1-3", got.Side, got.Start, got.End)
	}
	wantSnippet := []string{" package a", " ", "-func old() int { return 1 }", "+func renewed() int { return 2 }"}
	if !reflect.DeepEqual(got.Snippet, wantSnippet) {
		t.Errorf("snippet = %q\nwant      %q", got.Snippet, wantSnippet)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "lines 1-3")
}

func TestModel_StartComment_ACommentOnOnlyRemovedLinesUsesTheOldLineNumbers(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "j", "j", "c")
	uitest.Press(m, "why remove it?", "enter")

	got := uitest.Only(t, store)
	if got.Side != review.Old || got.Start != 3 || got.End != 3 {
		t.Errorf("comment is on %s %d-%d, want old 3-3", got.Side, got.Start, got.End)
	}
	uitest.WantDrawn(t, m, uitest.Medium, "why remove it?", "removed line 3")
}

func TestModel_StartComment_InTheSplitViewACommentOnAReplacedLineGoesOnTheNewSide(t *testing.T) {
	store, _ := review.Open("")
	m := uitest.Start(uitest.NewSource(), ui.Options{Comments: store})
	m.Update(tty.Resize{Width: uitest.Huge, Height: 40})
	uitest.Press(m, "enter", "home", "j", "j", "c") // the row pairing "func old" with "func renewed"
	uitest.Press(m, "x", "enter")

	got := uitest.Only(t, store)
	if got.Side != review.New || got.Start != 3 {
		t.Errorf("comment is on %s %d, want new 3", got.Side, got.Start)
	}
	wantSnippet := []string{"-func old() int { return 1 }", "+func renewed() int { return 2 }"}
	if !reflect.DeepEqual(got.Snippet, wantSnippet) {
		t.Errorf("snippet = %q\nwant      %q", got.Snippet, wantSnippet)
	}
	uitest.WantDrawn(t, m, uitest.Huge, "line 3")
}

func TestModel_StartComment_AFailedSaveIsReported(t *testing.T) {
	// The folder exists, so the store opens, but nothing can be written to it.
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := review.Open(filepath.Join(dir, "comments.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0o700)
	m := uitest.Start(uitest.NewSource(), ui.Options{Comments: store})
	m.Update(tty.Resize{Width: uitest.Medium, Height: 40})
	uitest.Press(m, "enter", "c")
	uitest.Press(m, "will not reach the disk", "enter")

	uitest.WantDrawn(t, m, uitest.Medium, "not saved")
}
