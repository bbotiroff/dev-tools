package suggest_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
)

var claude = apptest.Programs[0]

func suggest(t *testing.T, s *app.Suggester, w *apptest.Writer) (string, error) {
	t.Helper()
	s.Write = w.Write
	return s.Suggest(context.Background(), claude, harness.Request{Text: "the request", Lines: 1})
}

// The program starts in a folder of its own, empty, under the plugin's data
// folder, never in the repository; the folder is gone afterwards.
func TestSuggester_Suggest_RunsTheProgramInAnEmptyFolderAndRemovesIt(t *testing.T) {
	data := t.TempDir()
	w := &apptest.Writer{Answer: "Add the harness\n"}

	message, err := suggest(t, &app.Suggester{DataRoot: data}, w)

	if err != nil || message != "Add the harness" {
		t.Fatalf("message %q, err %v", message, err)
	}
	if len(w.Calls) != 1 {
		t.Fatalf("the program ran %d times", len(w.Calls))
	}
	call := w.Calls[0]
	if call.Program.Name != "claude" || call.Request != "the request" {
		t.Errorf("ran %s with %q", call.Program.Name, call.Request)
	}
	if !call.DirEmpty || filepath.Dir(call.Dir) != filepath.Join(data, "run") {
		t.Errorf("working folder %s (empty %v), want an empty folder in %s", call.Dir, call.DirEmpty, filepath.Join(data, "run"))
	}
	if _, err := os.Stat(call.Dir); !os.IsNotExist(err) {
		t.Errorf("the working folder is still there: %v", err)
	}
}

func TestSuggester_Suggest_UsesATemporaryFolderOutsideHerdr(t *testing.T) {
	w := &apptest.Writer{Answer: "Add the harness"}

	if _, err := suggest(t, &app.Suggester{}, w); err != nil {
		t.Fatal(err)
	}

	dir := w.Calls[0].Dir
	if !w.Calls[0].DirEmpty || !strings.HasPrefix(filepath.Base(dir), "review-me-message-") {
		t.Errorf("working folder %s (empty %v)", dir, w.Calls[0].DirEmpty)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("the working folder is still there: %v", err)
	}
}

// Models wrap answers in code fences and indent them, though asked not to.
// What could move the cursor or hide text is made visible, as everywhere.
func TestSuggester_Suggest_TidiesTheAnswer(t *testing.T) {
	for _, tc := range []struct{ name, answer, want string }{
		{"fenced", "```\nAdd the harness\n\nIt runs claude.\n```\n", "Add the harness\n\nIt runs claude."},
		{"fenced with a language", "```text\nAdd the harness\n```", "Add the harness"},
		{"indented", "  Add the harness\n\n  It runs claude.  \n", "Add the harness\n\nIt runs claude."},
		{"blank lines around", "\n\nAdd the harness\n\n\n", "Add the harness"},
		{"control characters", "Add the \x1b[31mharness\x07", "Add the ␛[31mharness␇"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			message, err := suggest(t, &app.Suggester{DataRoot: t.TempDir()}, &apptest.Writer{Answer: tc.answer})
			if err != nil || message != tc.want {
				t.Errorf("message %q (err %v), want %q", message, err, tc.want)
			}
		})
	}
}

func TestSuggester_Suggest_RefusesAnEmptyAnswer(t *testing.T) {
	_, err := suggest(t, &app.Suggester{DataRoot: t.TempDir()}, &apptest.Writer{Answer: "```\n\n```\n"})

	if !errors.Is(err, app.ErrNoSuggestion) {
		t.Errorf("err = %v, want ErrNoSuggestion", err)
	}
}

func TestSuggester_Suggest_RefusesAnAnswerOver100Lines(t *testing.T) {
	answer := "Subject\n\n" + strings.Repeat("a line of body\n", 100)

	_, err := suggest(t, &app.Suggester{DataRoot: t.TempDir()}, &apptest.Writer{Answer: answer})

	if !errors.Is(err, app.ErrNoSuggestion) {
		t.Errorf("err = %v, want ErrNoSuggestion", err)
	}
}

func TestSuggester_Suggest_PassesOnTheProgramsError(t *testing.T) {
	failed := errors.New("codex: ERROR: Your access token could not be refreshed.")

	_, err := suggest(t, &app.Suggester{DataRoot: t.TempDir()}, &apptest.Writer{Err: failed})

	if !errors.Is(err, failed) {
		t.Errorf("err = %v, want the program's error", err)
	}
}

func TestSuggester_Suggest_GivesUpAfterTheWait(t *testing.T) {
	s := &app.Suggester{DataRoot: t.TempDir(), Wait: 100 * time.Millisecond}

	_, err := suggest(t, s, &apptest.Writer{Block: true})

	if err == nil || err.Error() != "claude gave no answer within 100ms" {
		t.Errorf("err = %v", err)
	}
}

func TestSuggester_Suggest_StopsWhenCancelled(t *testing.T) {
	w := &apptest.Writer{Block: true}
	s := &app.Suggester{DataRoot: t.TempDir(), Write: w.Write}
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)

	_, err := s.Suggest(ctx, claude, harness.Request{Text: "the request"})

	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v, want context.Canceled", err)
	}
}
