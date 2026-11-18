package uitest

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// ModalRows returns the rows of the box on screen, without its frame: the
// title from the top border, then each line inside. ok is false when no box
// is drawn.
func ModalRows(m *ui.Model) (title string, inside []string, top, left int, ok bool) {
	rows := Drawn(m, m.Width)
	for i, row := range rows {
		at := strings.Index(row, "┌")
		if at < 0 {
			continue
		}
		left = len([]rune(row[:at]))
		title = strings.Trim(strings.TrimSpace(row[at:]), "┌┐─ ")
		for _, line := range rows[i+1:] {
			if strings.Contains(line, "└") {
				return title, inside, i, left, true
			}
			text := strings.TrimSpace(line)
			text = strings.TrimSuffix(strings.TrimPrefix(text, "│"), "│")
			inside = append(inside, strings.TrimSpace(text))
		}
	}
	return "", nil, 0, 0, false
}

// ModalText is the text in the box, its lines joined with single spaces.
func ModalText(m *ui.Model) string {
	_, inside, _, _, _ := ModalRows(m)
	return strings.Join(strings.Fields(strings.Join(inside, " ")), " ")
}

func WantModal(t *testing.T, m *ui.Model, title string, wants ...string) {
	t.Helper()
	got, _, _, _, ok := ModalRows(m)
	if !ok {
		t.Fatalf("no box is drawn:\n%s", DrawnText(m, m.Width))
	}
	if got != title {
		t.Errorf("box title = %q, want %q", got, title)
	}
	text := ModalText(m)
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Errorf("the box does not say %q:\n%s", want, DrawnText(m, m.Width))
		}
	}
}
