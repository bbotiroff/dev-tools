package escape_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

func TestPrinted_ALineRewrittenAfterACarriageReturnKeepsItsLastText(t *testing.T) {
	cases := map[string]struct{ in, want string }{
		"a progress counter":        {"checking 1/3\rchecking 2/3\rchecking 3/3\ndone\n", "checking 3/3\ndone\n"},
		"a Windows line ending":     {"one\r\ntwo\r\n", "one\ntwo\n"},
		"colours and a rewrite":     {"\x1b[33m50%\x1b[0m\r\x1b[32m100%\x1b[0m\n", "100%\n"},
		"no carriage return at all": {"plain\ntext", "plain\ntext"},
	}
	for name, c := range cases {
		if got := tty.Printed(c.in); got != c.want {
			t.Errorf("%s: Printed(%q) = %q, want %q", name, c.in, got, c.want)
		}
	}
}
