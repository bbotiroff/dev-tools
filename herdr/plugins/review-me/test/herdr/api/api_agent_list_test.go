package api_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestClient_AgentList_AndAgentGetDecodeTheAgents(t *testing.T) {
	agent := `{"agent":"claude","name":"reviewer","agent_status":"blocked","pane_id":"w3:p1","tab_id":"w3:t1","workspace_id":"w3","focused":true}`
	client, seen := apiClient(t, map[string]string{
		"agent.list": `{"type":"agent_list","agents":[` + agent + `,{"agent":null,"agent_status":"unknown","pane_id":"w3:p2","tab_id":"w3:t2","workspace_id":"w3"}]}`,
		"agent.get":  `{"type":"agent_info","agent":` + agent + `}`,
	})
	want := herdr.Agent{PaneID: "w3:p1", TabID: "w3:t1", WorkspaceID: "w3", Kind: "claude", Name: "reviewer", Status: "blocked"}

	agents, err := client.AgentList()
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 2 || agents[0] != want || agents[1].Kind != "" || agents[1].Status != "unknown" {
		t.Errorf("agents = %+v", agents)
	}
	<-seen

	got, err := client.AgentGet("w3:p1")
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Errorf("agent = %+v\nwant    %+v", got, want)
	}
	if req := <-seen; req.Method != "agent.get" || params(t, req)["target"] != "w3:p1" {
		t.Errorf("request = %s %s", req.Method, req.Params)
	}
}
