package socket_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestAllowedRequests_AreExactlyTheNineTheDocumentationLists(t *testing.T) {
	want := []string{
		"agent.get", "agent.list",
		"pane.get", "pane.list", "pane.process_info", "pane.send_input",
		"plugin.pane.close", "plugin.pane.focus", "plugin.pane.open",
	}
	got := herdr.AllowedRequests()
	if len(got) != len(want) {
		t.Fatalf("allowed requests = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("allowed requests = %v, want %v", got, want)
			break
		}
	}
}
