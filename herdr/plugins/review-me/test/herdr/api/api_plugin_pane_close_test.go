package api_test

import (
	"testing"
)

func TestClient_PluginPaneClose_AndPluginPaneFocusNameThePane(t *testing.T) {
	client, seen := apiClient(t, map[string]string{
		"plugin.pane.close": `{"type":"plugin_pane_closed","pane_id":"w3:p9"}`,
		"plugin.pane.focus": `{"type":"plugin_pane_focused","plugin_pane":{"plugin_id":"p","entrypoint":"review","pane":{"pane_id":"w3:p9"}}}`,
	})

	if err := client.PluginPaneClose("w3:p9"); err != nil {
		t.Fatal(err)
	}
	if req := <-seen; req.Method != "plugin.pane.close" || params(t, req)["pane_id"] != "w3:p9" {
		t.Errorf("close request = %s %s", req.Method, req.Params)
	}
	if err := client.PluginPaneFocus("w3:p9"); err != nil {
		t.Fatal(err)
	}
	if req := <-seen; req.Method != "plugin.pane.focus" || params(t, req)["pane_id"] != "w3:p9" {
		t.Errorf("focus request = %s %s", req.Method, req.Params)
	}
}
