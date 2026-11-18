package api_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestClient_PluginPaneOpen_SendsTheParamsAndDecodesThePane(t *testing.T) {
	client, seen := apiClient(t, map[string]string{
		"plugin.pane.open": `{"type":"plugin_pane_opened","plugin_pane":{"plugin_id":"p","entrypoint":"review",
			"pane":{"pane_id":"w3:p9","tab_id":"w3:t1","workspace_id":"w3","focused":true,"agent_status":"unknown"}}}`,
	})

	pane, err := client.PluginPaneOpen(herdr.OpenParams{
		PluginID:   "bbotiroff.herdr-review-me",
		Entrypoint: "review",
		Placement:  "overlay",
		Focus:      true,
		Env:        map[string]string{"REVIEW_ME_REPO_DIR": "/repo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if pane.PaneID != "w3:p9" {
		t.Errorf("pane = %+v", pane)
	}
	want := map[string]any{
		"plugin_id":  "bbotiroff.herdr-review-me",
		"entrypoint": "review",
		"placement":  "overlay",
		"focus":      true,
		"env":        map[string]any{"REVIEW_ME_REPO_DIR": "/repo"},
	}
	if got := params(t, <-seen); !reflect.DeepEqual(got, want) {
		t.Errorf("params = %v\nwant     %v", got, want)
	}
}
