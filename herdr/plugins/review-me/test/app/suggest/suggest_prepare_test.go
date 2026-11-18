package suggest_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
)

const instructions = "Write a git commit message for the staged changes below. First line: a summary of at most 72 characters. " +
	"Then, if useful, a blank line and a short body. Reply with the message only: no preamble, no code fences."

const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n"

func TestSuggester_Prepare_IsTheFixedRequestThenTheStagedDiff(t *testing.T) {
	diff := &apptest.Diff{Patch: patch}
	s := &app.Suggester{Diff: diff.StagedDiff}

	request, err := s.Prepare()

	if err != nil {
		t.Fatal(err)
	}
	if want := instructions + "\n\n" + patch; request.Text != want {
		t.Errorf("request:\n%q\nwant:\n%q", request.Text, want)
	}
	if request.Lines != 6 || request.Cut {
		t.Errorf("lines %d, cut %v; want 6 lines, not cut", request.Lines, request.Cut)
	}
	if len(diff.Asked) != 1 || diff.Asked[0] {
		t.Errorf("asked for %v, want the diff alone", diff.Asked)
	}
}

// A diff of megabytes would cost much and help little. Its start is sent,
// after git's summary of every staged file, and the request says it is cut.
func TestSuggester_Prepare_CutsADiffOver100KBAndSendsTheSummaryFirst(t *testing.T) {
	var big strings.Builder
	for i := 0; big.Len() < 150<<10; i++ {
		fmt.Fprintf(&big, "+line %06d of a large staged file\n", i)
	}
	stat := " big.txt | 4400 ++++\n 1 file changed, 4400 insertions(+)\n"
	diff := &apptest.Diff{Patch: big.String(), Stat: stat}
	s := &app.Suggester{Diff: diff.StagedDiff}

	request, err := s.Prepare()

	if err != nil {
		t.Fatal(err)
	}
	if !request.Cut || request.Lines != strings.Count(big.String(), "\n") {
		t.Errorf("cut %v, lines %d; want cut, and the lines of the whole diff", request.Cut, request.Lines)
	}
	text := request.Text
	switch {
	case !strings.HasPrefix(text, instructions+"\n\n"):
		t.Error("the request does not begin with the instructions")
	case !strings.Contains(text, stat):
		t.Error("the summary of the staged files is missing")
	case strings.Index(text, stat) > strings.Index(text, "+line 000000"):
		t.Error("the summary comes after the diff")
	case !strings.Contains(text, "cut at 100 KB"):
		t.Error("the request does not say the diff is cut")
	case strings.Contains(text, "+line 004000"):
		t.Error("the end of the diff was sent")
	case len(text) > 102<<10:
		t.Errorf("the request is %d bytes", len(text))
	}
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "+line ") && len(line) != len("+line 000000 of a large staged file") {
			t.Errorf("a line of the diff was cut in the middle: %q", line)
		}
	}
}

func TestSuggester_Prepare_SaysWhenNothingIsStaged(t *testing.T) {
	s := &app.Suggester{Diff: (&apptest.Diff{Patch: ""}).StagedDiff}

	if _, err := s.Prepare(); !errors.Is(err, app.ErrNothingStaged) {
		t.Errorf("err = %v, want ErrNothingStaged", err)
	}
}

func TestSuggester_Prepare_PassesOnAnErrorReadingTheDiff(t *testing.T) {
	broken := errors.New("git stopped")
	s := &app.Suggester{Diff: (&apptest.Diff{Err: broken}).StagedDiff}

	if _, err := s.Prepare(); !errors.Is(err, broken) {
		t.Errorf("err = %v, want git's error", err)
	}
}
