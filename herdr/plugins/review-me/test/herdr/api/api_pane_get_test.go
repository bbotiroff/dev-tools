package api_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestClient_PaneGet_DecodesOnePane(t *testing.T) {
	client, seen := apiClient(t, map[string]string{
		"pane.get": `{"type":"pane_info","pane":{"pane_id":"w3:p1","tab_id":"w3:t1","workspace_id":"w3",
			"focused":true,"agent":"claude","agent_status":"working","cwd":"/repo","foreground_cwd":"/repo"}}`,
	})

	pane, err := client.PaneGet("w3:p1")
	if err != nil {
		t.Fatal(err)
	}
	want := herdr.Pane{PaneID: "w3:p1", TabID: "w3:t1", WorkspaceID: "w3", Focused: true, Agent: "claude", AgentStatus: "working", Cwd: "/repo"}
	if pane != want {
		t.Errorf("pane = %+v\nwant   %+v", pane, want)
	}
	if req := <-seen; req.Method != "pane.get" || params(t, req)["pane_id"] != "w3:p1" {
		t.Errorf("request = %s %s", req.Method, req.Params)
	}
}
