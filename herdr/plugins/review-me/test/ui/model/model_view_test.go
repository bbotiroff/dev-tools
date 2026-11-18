package model_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_View_WritingACommentSurvivesAnySize(t *testing.T) {
	for _, size := range [][2]int{{0, 0}, {1, 1}, {10, 4}, {30, 6}, {99, 9}, {120, 12}, {200, 50}} {
		m, _, _ := uitest.Reviewing(t)
		uitest.Press(m, "c")
		uitest.Press(m, "some text", "alt+enter")
		m.Update(tty.Resize{Width: size[0], Height: size[1]})
		if rows := m.View(); len(rows) != size[1] {
			t.Errorf("size %v: %d rows", size, len(rows))
		}
		uitest.Press(m, "more", "enter")
		uitest.Press(m, "l")
		if rows := m.View(); len(rows) != size[1] {
			t.Errorf("size %v with the comment list open: %d rows", size, len(rows))
		}
	}
}

func TestModel_View_TheDiffViewSurvivesAnySize(t *testing.T) {
	for _, size := range [][2]int{{0, 0}, {1, 1}, {8, 3}, {20, 5}, {40, 6}, {99, 9}, {100, 9}, {300, 80}} {
		for _, keys := range [][]string{{"enter"}, {"enter", "|"}, {"enter", "|", "|"}, {}} {
			m := uitest.Start(uitest.NewSource(), ui.Options{})
			uitest.Press(m, keys...)
			m.Update(tty.Resize{Width: size[0], Height: size[1]})
			uitest.Press(m, "j", "]", "right", "f")
			rows := m.View()
			if len(rows) != size[1] {
				t.Errorf("size %v after %v: %d rows", size, keys, len(rows))
			}
			for _, row := range rows {
				if got := tty.Width(uitest.ColourCodes.ReplaceAllString(row.Render(size[0]), "")); got != size[0] {
					t.Errorf("size %v after %v: a row is %d columns wide", size, keys, got)
				}
			}
		}
	}
}

func TestModel_View_AlwaysFillsTheScreenExactly(t *testing.T) {
	sizes := [][2]int{{0, 0}, {1, 1}, {5, 2}, {80, 3}, {80, 4}, {80, 5}, {20, 8}, {200, 60}}
	for _, size := range sizes {
		for _, picker := range []bool{false, true} {
			m := uitest.Start(uitest.NewSource(), ui.Options{})
			if picker {
				uitest.Press(m, "G")
			}
			m.Update(tty.Resize{Width: size[0], Height: size[1]})
			if rows := m.View(); len(rows) != size[1] {
				t.Errorf("size %v, picker %v: view has %d rows", size, picker, len(rows))
			}
		}
	}
}
