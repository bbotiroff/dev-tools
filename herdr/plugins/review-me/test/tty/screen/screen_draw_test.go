package screen_test

import (
	"bytes"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestScreen_Draw_FirstDrawPaintsEveryLine(t *testing.T) {
	var out bytes.Buffer
	screen := tty.NewScreen(&out)

	screen.Draw([]string{"one", "two"})

	if got, want := out.String(), "\x1b[1;1Hone\x1b[2;1Htwo"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestScreen_Draw_RepaintsOnlyChangedLines(t *testing.T) {
	var out bytes.Buffer
	screen := tty.NewScreen(&out)
	screen.Draw([]string{"one", "two", "three"})
	out.Reset()

	screen.Draw([]string{"one", "TWO", "three"})

	if got, want := out.String(), "\x1b[2;1HTWO"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestScreen_Draw_WithNoChangesWritesNothing(t *testing.T) {
	var out bytes.Buffer
	screen := tty.NewScreen(&out)
	screen.Draw([]string{"one"})
	out.Reset()

	screen.Draw([]string{"one"})

	if out.Len() != 0 {
		t.Errorf("wrote %q for an unchanged frame", out.String())
	}
}

func TestScreen_Draw_ClearsLinesTheNewFrameNoLongerHas(t *testing.T) {
	var out bytes.Buffer
	screen := tty.NewScreen(&out)
	screen.Draw([]string{"one", "two", "three"})
	out.Reset()

	screen.Draw([]string{"one"})

	if got, want := out.String(), "\x1b[2;1H\x1b[2K\x1b[3;1H\x1b[2K"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
