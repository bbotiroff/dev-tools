package api_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestClient_PaneList_DecodesThePanesOfAWorkspace(t *testing.T) {
	client, seen := apiClient(t, map[string]string{
		"pane.list": `{"type":"pane_list","panes":[
			{"pane_id":"w3:p1","tab_id":"w3:t1","workspace_id":"w3","focused":true,"agent":"claude","agent_status":"working","cwd":"/repo"},
			{"pane_id":"w3:p2","tab_id":"w3:t1","workspace_id":"w3","focused":false,"agent_status":"unknown"}]}`,
	})

	panes, err := client.PaneList("w3")
	if err != nil {
		t.Fatal(err)
	}
	want := []herdr.Pane{
		{PaneID: "w3:p1", TabID: "w3:t1", WorkspaceID: "w3", Focused: true, Agent: "claude", AgentStatus: "working", Cwd: "/repo"},
		{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3", AgentStatus: "unknown"},
	}
	if !reflect.DeepEqual(panes, want) {
		t.Errorf("panes = %+v\nwant   %+v", panes, want)
	}
	req := <-seen
	if req.Method != "pane.list" || params(t, req)["workspace_id"] != "w3" {
		t.Errorf("request = %s %s", req.Method, req.Params)
	}
}
