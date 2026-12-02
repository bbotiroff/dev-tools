package engine_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/engine"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// answerOf is what the mod reads for a result or an error.
func answerOf(t *testing.T, result any, err error) map[string]any {
	t.Helper()
	var b bytes.Buffer
	if werr := engine.Write(&b, result, err); werr != nil {
		t.Fatal(werr)
	}
	if bytes.Count(b.Bytes(), []byte("\n")) != 1 || !bytes.HasSuffix(b.Bytes(), []byte("\n")) {
		t.Errorf("the answer is not one line: %q", b.String())
	}
	var out map[string]any
	if err := json.Unmarshal(b.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestWrite_AResultIsOK(t *testing.T) {
	out := answerOf(t, []string{"a"}, nil)
	if out["ok"] != true || out["error"] != nil {
		t.Errorf("answer = %v", out)
	}
}

func TestWrite_AFailedGitCarriesItsExitStatusAndWhatItPrinted(t *testing.T) {
	err := &git.ExitError{Args: []string{"commit"}, Code: 1, Stderr: "lint failed\nx.go:3: unused"}

	out := answerOf(t, nil, err)

	if out["ok"] != false || out["kind"] != "exit" || out["code"] != 1.0 || out["stderr"] != "lint failed\nx.go:3: unused" {
		t.Errorf("answer = %v", out)
	}
}

func TestWrite_KnownErrorsAreNamed(t *testing.T) {
	for err, kind := range map[error]string{
		git.ErrNotARepo:                "not_a_repo",
		git.ErrTooLarge:                "too_large",
		git.ErrBusy:                    "busy",
		git.ErrNoBase:                  "no_base",
		engine.BadRequest{Reason: "x"}: "bad_request",
		errors.New("something else"):   "",
	} {
		if got := answerOf(t, nil, err)["kind"]; (got == nil && kind != "") || (got != nil && got != kind) {
			t.Errorf("%v: kind = %v, want %q", err, got, kind)
		}
	}
}
