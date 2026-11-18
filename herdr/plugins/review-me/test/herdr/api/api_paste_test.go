package api_test

import (
	"reflect"
	"testing"
)

// Paste must deliver text and nothing else. pane.send_input can also carry
// keys, Enter among them; the request must never have that field.
func TestClient_Paste_SendsTextAndNeverKeys(t *testing.T) {
	client, seen := apiClient(t, map[string]string{"pane.send_input": `{"type":"ok"}`})

	if err := client.Paste("w3:p1", "line one\nline two"); err != nil {
		t.Fatal(err)
	}

	req := <-seen
	if req.Method != "pane.send_input" {
		t.Errorf("method = %q, want pane.send_input", req.Method)
	}
	want := map[string]any{"pane_id": "w3:p1", "text": "line one\nline two"}
	if got := params(t, req); !reflect.DeepEqual(got, want) {
		t.Errorf("params = %v\nwant     %v (no other field, in particular no keys)", got, want)
	}
}
