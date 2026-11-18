package text_test

import (
	"regexp"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// u returns the character with the given code point. The invisible ones are
// written this way so that this file itself contains none.
func u(code rune) string { return string(code) }

var sgr = regexp.MustCompile(`\x1b\[[0-9;]*m`)

// plain strips the colour sequences Render adds, leaving what the user sees.
func plain(rendered string) string { return sgr.ReplaceAllString(rendered, "") }

func spansText(spans []tty.Span) string {
	var b strings.Builder
	for _, span := range spans {
		b.WriteString(span.Text)
	}
	return b.String()
}
