package api_test

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/herdr/herdrtest"
)

// apiClient returns a client whose server answers every method from replies.
func apiClient(t *testing.T, replies map[string]string) (*herdr.Client, chan herdrtest.Request) {
	t.Helper()
	path, seen := herdrtest.FakeServer(t, func(req herdrtest.Request) string {
		result, ok := replies[req.Method]
		if !ok {
			return `{"id":"x","error":{"code":"unknown_method","message":"` + req.Method + `"}}`
		}
		// Fixtures are written across several lines; the wire format is one line.
		var line bytes.Buffer
		if err := json.Compact(&line, []byte(`{"id":"x","result":`+result+`}`)); err != nil {
			t.Errorf("fixture for %s is not valid JSON: %v", req.Method, err)
		}
		return line.String()
	})
	return &herdr.Client{SocketPath: path, Timeout: time.Second}, seen
}

func params(t *testing.T, req herdrtest.Request) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(req.Params, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
