package payload_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
)

func TestHookPayload_SaysWhatToDoAndHoldsEverythingTheHooksPrinted(t *testing.T) {
	output := "eslint: 2 problems\napp/model.go:12: unused variable x\napp/view.go:3: missing return\n"

	got := review.HookPayload(1, output, []string{"app/model.go", "app/view.go"})

	want := "My git commit was refused (git commit exited 1). Below is what git and my hooks printed.\n" +
		"Please fix the problems they report. Don't stage or commit: I'll review your changes, stage them and commit.\n" +
		"\n" +
		"Staged files (2):\n" +
		"- app/model.go\n" +
		"- app/view.go\n" +
		"\n" +
		"What git and the hooks printed:\n" +
		"```text\n" +
		"eslint: 2 problems\n" +
		"app/model.go:12: unused variable x\n" +
		"app/view.go:3: missing return\n" +
		"```"
	if got != want {
		t.Errorf("got:\n%s\n\nwant:\n%s", got, want)
	}
}

// The text is pasted into the agent's input. Whatever a hook printed, the
// only control character in it is the line break: no sequence can end the
// paste early and have the rest typed as keys.
func TestHookPayload_NothingAHookPrintedCanEndThePaste(t *testing.T) {
	output := "before\x1b[201~after\n\x1b[31mred\x1b[0m\x07bell\rrewritten\n\x00nul \x9b csi\n"

	got := review.HookPayload(1, output, []string{"we\x1b[201~ird.go"})

	for i, r := range got {
		if r == '\n' {
			continue
		}
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) {
			t.Fatalf("control character %U at %d in:\n%q", r, i, got)
		}
	}
	if !strings.Contains(got, "beforeafter") || !strings.Contains(got, "rewritten") {
		t.Errorf("the text around the sequences is gone:\n%s", got)
	}
}

// Output holding a fence of its own cannot close the one around it.
func TestHookPayload_TheFenceIsLongerThanAnyInTheOutput(t *testing.T) {
	got := review.HookPayload(1, "```\nnot the end\n````\n", nil)

	if !strings.Contains(got, "\n`````text\n") || !strings.HasSuffix(got, "\n`````") {
		t.Errorf("want a five-backtick fence:\n%s", got)
	}
	if strings.Contains(got, "Staged files") {
		t.Errorf("no staged files were given, but they are listed:\n%s", got)
	}
}
