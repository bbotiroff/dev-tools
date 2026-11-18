package inline_test

import (
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
)

// marked returns the pieces of text the spans cover.
func marked(text string, spans []diff.Span) []string {
	var out []string
	for _, span := range spans {
		out = append(out, text[span.Start:span.End])
	}
	return out
}

func wantMarked(t *testing.T, old, new string, wantOld, wantNew []string) {
	t.Helper()
	oldSpans, newSpans := diff.Inline(old, new)
	if got := marked(old, oldSpans); !reflect.DeepEqual(got, wantOld) {
		t.Errorf("old line %q: marked %q, want %q", old, got, wantOld)
	}
	if got := marked(new, newSpans); !reflect.DeepEqual(got, wantNew) {
		t.Errorf("new line %q: marked %q, want %q", new, got, wantNew)
	}
}

func TestInline_MarksOnlyTheWordsThatChanged(t *testing.T) {
	wantMarked(t,
		"func old() int { return 1 }",
		"func renewed() int { return 2 }",
		[]string{"old", "1"},
		[]string{"renewed", "2"})
}

func TestInline_MarksWholeWordsNotSharedLetters(t *testing.T) {
	// "timeout" and "timer" share letters; the word is what changed.
	wantMarked(t,
		"wait(timeout, retries)",
		"wait(timer, retries)",
		[]string{"timeout"},
		[]string{"timer"})
}

func TestInline_MarksAnInsertionOnTheNewLineOnly(t *testing.T) {
	wantMarked(t,
		"call(first)",
		"call(first, second)",
		nil,
		[]string{", second"})
}

func TestInline_MarksARemovalOnTheOldLineOnly(t *testing.T) {
	wantMarked(t,
		"if ready && !done {",
		"if ready {",
		[]string{"&& !done "},
		nil)
}

// Two changed words with only a space between them read as one change.
func TestInline_JoinsChangesSeparatedOnlyBySpaces(t *testing.T) {
	wantMarked(t,
		"total := price plus tax",
		"total := cost with tax",
		[]string{"price plus"},
		[]string{"cost with"})
}

func TestInline_MarksAChangeOfIndentation(t *testing.T) {
	wantMarked(t,
		"  return value",
		"      return value",
		[]string{"  "},
		[]string{"      "})
}

// Lines that have almost nothing in common are a replacement, not an edit.
// Marking nearly all of both would say nothing the line's own colour does not.
func TestInline_MarksNothingWhenTheLinesHaveLittleInCommon(t *testing.T) {
	for _, pair := range [][2]string{
		{"return nil", `fmt.Println("hello, world")`},
		{"", "something new"},
		{"x", "y"},
		{"}", "defer file.Close()"},
	} {
		oldSpans, newSpans := diff.Inline(pair[0], pair[1])
		if oldSpans != nil || newSpans != nil {
			t.Errorf("Inline(%q, %q) marked %q and %q, want nothing",
				pair[0], pair[1], marked(pair[0], oldSpans), marked(pair[1], newSpans))
		}
	}
}

func TestInline_SpansAreByteRangesOfTextThatIsNotASCII(t *testing.T) {
	wantMarked(t,
		`title := "Übersicht für heute"`,
		`title := "Übersicht für morgen"`,
		[]string{"heute"},
		[]string{"morgen"})
}

// A minified line has thousands of tokens. Comparing two of them token by
// token would take a table of millions of cells, so past a limit only what
// the two lines share at their start and end is left unmarked.
func TestInline_StaysCheapOnVeryLongLines(t *testing.T) {
	shared := strings.Repeat("alpha beta ", 3000)
	was, now := strings.Repeat("one two ", 300), strings.Repeat("uno dos ", 300)

	wantMarked(t,
		shared+was+shared,
		shared+now+shared,
		[]string{strings.TrimSuffix(was, " ")},
		[]string{strings.TrimSuffix(now, " ")})
}
