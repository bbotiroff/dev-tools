package editor_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func editorRows(e *ui.Editor, rows, width int) []string {
	var out []string
	for _, line := range e.View(rows, width) {
		out = append(out, uitest.ColourCodes.ReplaceAllString(line.Render(width), ""))
	}
	return out
}

func TestEditor_View_ShowsTheTitleTheTextAndStaysInItsRows(t *testing.T) {
	e, _ := newTestEditor("first line\nsecond line")

	rows := editorRows(e, 5, 40)

	if len(rows) != 5 {
		t.Fatalf("view has %d rows, want 5", len(rows))
	}
	text := strings.Join(rows, "\n")
	for _, want := range []string{"Comment", "first line", "second line"} {
		if !strings.Contains(text, want) {
			t.Errorf("editor does not show %q:\n%s", want, text)
		}
	}
}

func TestEditor_View_KeepsTheCursorVisible(t *testing.T) {
	e, _ := newTestEditor("l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8")

	text := strings.Join(editorRows(e, 4, 40), "\n") // title plus three lines of text
	if !strings.Contains(text, "l8") || strings.Contains(text, "l1") {
		t.Errorf("the editor does not follow the cursor to the last line:\n%s", text)
	}
	edit(e, "up", "up", "up", "up", "up", "up", "up")
	text = strings.Join(editorRows(e, 4, 40), "\n")
	if !strings.Contains(text, "l1") {
		t.Errorf("the editor does not follow the cursor back to the first line:\n%s", text)
	}

	long, _ := newTestEditor(strings.Repeat("word ", 30) + "THE_END")
	if text := strings.Join(editorRows(long, 3, 30), "\n"); !strings.Contains(text, "THE_END") {
		t.Errorf("a long line does not scroll to the cursor:\n%s", text)
	}
}

func TestEditor_View_SurvivesAnySize(t *testing.T) {
	e, _ := newTestEditor("some\ntext")
	for _, size := range [][2]int{{0, 0}, {1, 1}, {2, 3}, {3, 1}, {10, 200}} {
		if rows := e.View(size[0], size[1]); len(rows) != max(0, size[0]) {
			t.Errorf("view(%d, %d) has %d rows", size[0], size[1], len(rows))
		}
	}
}
