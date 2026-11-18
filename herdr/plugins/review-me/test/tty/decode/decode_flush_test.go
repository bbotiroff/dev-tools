package decode_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestDecoder_Flush_LoneEscapeIsEscOnlyAfterFlush(t *testing.T) {
	d := &tty.Decoder{}
	if got := keys(t, d, "\x1b"); len(got) != 0 {
		t.Errorf("ESC alone produced %v before the timeout", got)
	}
	if !d.Pending() {
		t.Fatal("Pending() = false with an unresolved ESC")
	}
	events := d.Flush()
	if len(events) != 1 || events[0].(tty.Key).String() != "esc" {
		t.Errorf("Flush() = %#v, want one esc key", events)
	}
	if d.Pending() {
		t.Error("Pending() = true after Flush")
	}
}

// An escape sequence cut off in the middle is not a series of key presses:
// its "[" would otherwise act as the previous-hunk command. Only an ESC with
// nothing at all after it is the Escape key.
func TestDecoder_Flush_AnUnfinishedSequenceIsDroppedNotTyped(t *testing.T) {
	for _, partial := range []string{"\x1b[", "\x1b[1;", "\x1b[1;5", "\x1bO", "\x1b[20"} {
		d := &tty.Decoder{}
		if got := keys(t, d, partial); len(got) != 0 {
			t.Errorf("%q produced %v before the timeout", partial, got)
		}
		if events := d.Flush(); len(events) != 0 {
			t.Errorf("%q was flushed as %#v, want nothing", partial, events)
		}
		if got := keys(t, d, "j"); !reflect.DeepEqual(got, []string{"j"}) {
			t.Errorf("after %q the next key came out as %v", partial, got)
		}
	}
}
