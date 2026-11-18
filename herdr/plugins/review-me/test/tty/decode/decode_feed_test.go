package decode_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestDecoder_Feed_SingleKeys(t *testing.T) {
	cases := map[string]string{
		"q":         "q",
		"J":         "J",
		" ":         "space",
		"é":         "é",
		"日":         "日",
		"\r":        "enter",
		"\n":        "ctrl+j",
		"\t":        "tab",
		"\x7f":      "backspace",
		"\x08":      "backspace",
		"\x03":      "ctrl+c",
		"\x15":      "ctrl+u",
		"\x1b[A":    "up",
		"\x1b[B":    "down",
		"\x1b[C":    "right",
		"\x1b[D":    "left",
		"\x1bOA":    "up",
		"\x1bOD":    "left",
		"\x1b[H":    "home",
		"\x1b[F":    "end",
		"\x1b[1~":   "home",
		"\x1b[4~":   "end",
		"\x1b[3~":   "delete",
		"\x1b[5~":   "pgup",
		"\x1b[6~":   "pgdn",
		"\x1b[Z":    "shift+tab",
		"\x1b[1;5C": "ctrl+right",
		"\x1b[1;3A": "alt+up",
		"\x1b[1;2B": "shift+down",
		"\x1bb":     "alt+b",
		"\x1b\r":    "alt+enter",
	}
	for input, want := range cases {
		got := keys(t, &tty.Decoder{}, input)
		if !reflect.DeepEqual(got, []string{want}) {
			t.Errorf("input %q: got %v, want [%s]", input, got, want)
		}
	}
}

func TestDecoder_Feed_SeveralKeysInOneRead(t *testing.T) {
	got := keys(t, &tty.Decoder{}, "jk\x1b[Bq")
	if want := []string{"j", "k", "down", "q"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestDecoder_Feed_WaitsForTheRestOfASplitCharacter(t *testing.T) {
	d := &tty.Decoder{}
	encoded := "é" // two bytes
	if got := keys(t, d, encoded[:1]); len(got) != 0 {
		t.Errorf("half a character produced %v", got)
	}
	if got := keys(t, d, encoded[1:]); !reflect.DeepEqual(got, []string{"é"}) {
		t.Errorf("got %v, want [é]", got)
	}
}

func TestDecoder_Feed_EscapeSequenceSplitAcrossReadsIsOneKey(t *testing.T) {
	d := &tty.Decoder{}
	if got := keys(t, d, "\x1b"); len(got) != 0 {
		t.Errorf("got %v", got)
	}
	if got := keys(t, d, "[A"); !reflect.DeepEqual(got, []string{"up"}) {
		t.Errorf("got %v, want [up]", got)
	}
	if d.Pending() {
		t.Error("Pending() = true after a complete sequence")
	}
}

func TestDecoder_Feed_UnknownSequencesAreDropped(t *testing.T) {
	// A cursor position report, an SGR mouse report, and a device attributes reply.
	got := keys(t, &tty.Decoder{}, "\x1b[12;40R\x1b[<0;10;5M\x1b[?62;4cx")
	if want := []string{"x"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestDecoder_Feed_FocusReportsAreEvents(t *testing.T) {
	events := (&tty.Decoder{}).Feed([]byte("\x1b[Ia\x1b[O"))
	want := []tty.Event{tty.Focus{In: true}, tty.Key{Rune: 'a'}, tty.Focus{In: false}}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("got %#v\nwant %#v", events, want)
	}
}

func TestDecoder_Feed_BracketedPasteIsOneEvent(t *testing.T) {
	events := (&tty.Decoder{}).Feed([]byte("a\x1b[200~hello\nworld\x1b[201~b"))
	want := []tty.Event{tty.Key{Rune: 'a'}, tty.Paste{Text: "hello\nworld"}, tty.Key{Rune: 'b'}}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("got %#v\nwant %#v", events, want)
	}
}

func TestDecoder_Feed_PastedEscapeSequencesStayText(t *testing.T) {
	events := (&tty.Decoder{}).Feed([]byte("\x1b[200~up:\x1b[A q\x1b[201~"))
	want := []tty.Event{tty.Paste{Text: "up:\x1b[A q"}}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("got %#v\nwant %#v", events, want)
	}
}

func TestDecoder_Feed_PasteSplitAcrossReads(t *testing.T) {
	d := &tty.Decoder{}
	var events []tty.Event
	// The end marker ESC[201~ arrives in three pieces.
	for _, chunk := range []string{"\x1b[200~first ", "second\x1b[2", "01", "~x"} {
		events = append(events, d.Feed([]byte(chunk))...)
	}
	want := []tty.Event{tty.Paste{Text: "first second"}, tty.Key{Rune: 'x'}}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("got %#v\nwant %#v", events, want)
	}
}

func TestDecoder_Feed_InvalidUTF8BecomesReplacementCharacter(t *testing.T) {
	got := keys(t, &tty.Decoder{}, "\xffa")
	if want := []string{"�", "a"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}
