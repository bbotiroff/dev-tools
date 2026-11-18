package editor_test

import (
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// edit sends keys to an editor: a named key, "ctrl+x", "alt+enter", or each
// character of anything else. It reports whether the editor finished.
func edit(e *ui.Editor, keys ...string) (done bool) {
	for _, key := range keys {
		switch {
		case key == "alt+enter":
			done = e.Key(tty.Key{Name: "enter", Alt: true})
		case uitest.NamedKeys[key]:
			done = e.Key(tty.Key{Name: key})
		case strings.HasPrefix(key, "ctrl+"):
			done = e.Key(tty.Key{Rune: rune(key[len("ctrl+")]), Ctrl: true})
		default:
			for _, r := range key {
				done = e.Key(tty.Key{Rune: r})
			}
		}
	}
	return done
}

// newTestEditor returns an editor and a pointer to what it saved, if anything.
func newTestEditor(initial string) (*ui.Editor, *[]string) {
	saved := &[]string{}
	return ui.NewEditor("Comment", initial, func(text string) { *saved = append(*saved, text) }), saved
}
