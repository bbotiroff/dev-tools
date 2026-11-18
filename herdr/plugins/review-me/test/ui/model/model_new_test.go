package model_test

import (
	"path/filepath"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestNew_CommentsAreStillThereWhenThePaneIsOpenedAgain(t *testing.T) {
	path := filepath.Join(t.TempDir(), "comments.json")
	open := func() *ui.Model {
		store, err := review.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		m := uitest.Start(uitest.NewSource(), ui.Options{Comments: store})
		m.Update(tty.Resize{Width: uitest.Medium, Height: 40})
		uitest.Press(m, "enter")
		return m
	}
	first := open()
	uitest.Press(first, "c")
	uitest.Press(first, "do not lose me", "enter")

	second := open() // the pane was closed and toggled open again

	uitest.WantDrawn(t, second, uitest.Medium, "do not lose me")
}
