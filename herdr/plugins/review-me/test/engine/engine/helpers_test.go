package engine_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/config"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/engine"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// deps opens a repository the way main.go does for the desktop app's mod,
// with a data folder of its own, and the installed programs of apptest.
func deps(t *testing.T, repo *git.Repo) engine.Deps {
	t.Helper()
	d := engine.Deps{Repo: repo, Config: config.Config{DefaultScope: "uncommitted", DiffView: "auto"}, DataRoot: gittest.TempDir(t)}
	d.Now = func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC) }
	d.Find = func() []harness.Program { return apptest.Programs }
	return d
}

// handle answers one request, failing the test on an error.
func handle(t *testing.T, d engine.Deps, request string, params any) any {
	t.Helper()
	result, err := engine.Handle(gittest.Ctx, request, encode(t, params), d)
	if err != nil {
		t.Fatalf("%s: %v", request, err)
	}
	return result
}

func encode(t *testing.T, v any) []byte {
	t.Helper()
	if v == nil {
		return nil
	}
	encoded, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

// roundTrip turns a result into what the mod reads: plain JSON values.
func roundTrip(t *testing.T, result any) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(encode(t, result), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

type obj = map[string]any
