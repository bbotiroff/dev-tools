package diffview_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// backgroundOf returns the background of the drawn piece of text that is
// exactly text.
func backgroundOf(t *testing.T, m *ui.Model, text string) tty.Color {
	t.Helper()
	for _, line := range m.View() {
		for _, span := range line.Spans {
			if span.Text == text {
				return span.Style.BG
			}
		}
	}
	t.Fatalf("nothing drawn is exactly %q:\n%s", text, strings.Join(uitest.Drawn(m, m.Width), "\n"))
	return tty.Color{}
}
