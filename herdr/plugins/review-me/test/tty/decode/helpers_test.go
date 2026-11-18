package decode_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// keys feeds input and returns the names of the keys it produced.
func keys(t *testing.T, d *tty.Decoder, input string) []string {
	t.Helper()
	var out []string
	for _, ev := range d.Feed([]byte(input)) {
		key, ok := ev.(tty.Key)
		if !ok {
			t.Fatalf("input %q produced %#v, want only keys", input, ev)
		}
		out = append(out, key.String())
	}
	return out
}
