package commit_test

import (
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

func boxText(m *ui.Model) string {
	if m.Editor == nil || !m.CommitBox {
		return "<no commit box>"
	}
	return m.Editor.Text()
}
