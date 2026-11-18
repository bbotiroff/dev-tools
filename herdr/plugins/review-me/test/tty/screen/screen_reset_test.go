package screen_test

import (
	"bytes"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestScreen_Reset_ForcesAFullRepaint(t *testing.T) {
	var out bytes.Buffer
	screen := tty.NewScreen(&out)
	screen.Draw([]string{"one", "two"})
	out.Reset()

	screen.Reset()
	screen.Draw([]string{"one", "two"})

	if got, want := out.String(), "\x1b[2J\x1b[1;1Hone\x1b[2;1Htwo"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
