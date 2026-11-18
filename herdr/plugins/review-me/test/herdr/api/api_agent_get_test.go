package api_test

import (
	"testing"
)

func TestClient_AgentGet_ReportsTheAgentAsItIsNow(t *testing.T) {
	client, _ := apiClient(t, map[string]string{
		"agent.get": `{"type":"agent_info","agent":{"pane_id":"w3:p1","agent":"claude","agent_status":"done"}}`,
	})

	agent, err := client.AgentGet("w3:p1")
	if err != nil {
		t.Fatal(err)
	}
	if agent.PaneID != "w3:p1" || agent.Kind != "claude" || agent.Status != "done" {
		t.Errorf("agent = %+v", agent)
	}
}
