package uitest

import (
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// Sized returns a started model on a terminal of the given width.
func Sized(src *FakeSource, width int) *ui.Model {
	m := Start(src, ui.Options{})
	m.Update(tty.Resize{Width: width, Height: 30})
	return m
}

func DrawnText(m *ui.Model, width int) string { return strings.Join(Drawn(m, width), "\n") }

func WantDrawn(t *testing.T, m *ui.Model, width int, wants ...string) {
	t.Helper()
	text := DrawnText(m, width)
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Errorf("screen does not show %q:\n%s", want, text)
		}
	}
}

func WantNotDrawn(t *testing.T, m *ui.Model, width int, unwanted ...string) {
	t.Helper()
	text := DrawnText(m, width)
	for _, s := range unwanted {
		if strings.Contains(text, s) {
			t.Errorf("screen shows %q:\n%s", s, text)
		}
	}
}

// RowWith returns the first drawn row containing text.
func RowWith(t *testing.T, m *ui.Model, width int, text string) string {
	t.Helper()
	for _, row := range Drawn(m, width) {
		if strings.Contains(row, text) {
			return row
		}
	}
	t.Fatalf("no row shows %q:\n%s", text, DrawnText(m, width))
	return ""
}

const (
	Wide   = 120 // the list and the diff fit side by side
	Medium = 80  // one of them at a time
	Huge   = 180 // wide enough for a side-by-side diff as well
)

// WholePatch is the diff git prints, with the whole file as context, of a
// file of n lines, "line 1" to "line n", in which each line in changed was
// replaced by the given text.
func WholePatch(n int, changed map[int]string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "@@ -1,%d +1,%d @@\n", n, n)
	for i := 1; i <= n; i++ {
		if now, ok := changed[i]; ok {
			fmt.Fprintf(&b, "-line %d\n+%s\n", i, now)
		} else {
			fmt.Fprintf(&b, " line %d\n", i)
		}
	}
	return b.String()
}

func CursorText(m *ui.Model) string {
	if line := m.CursorLine(); line != nil {
		return line.Text
	}
	return "<no line>"
}
