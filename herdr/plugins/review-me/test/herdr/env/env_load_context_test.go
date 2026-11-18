package env_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestLoadContext_ParsesInvocationContext(t *testing.T) {
	ctx, err := herdr.LoadContext(env(map[string]string{
		"HERDR_PLUGIN_ID": "bbotiroff.herdr-review-me",
		"HERDR_PLUGIN_CONTEXT_JSON": `{"workspace_id":"w3","tab_id":"w3:t1","focused_pane_id":"w3:p1",
			"focused_pane_cwd":"/repo/sub","workspace_cwd":"/repo","focused_pane_status":null,
			"worktree":{"repo_key":"k","repo_name":"repo","repo_root":"/repo","checkout_path":"/repo-wt","is_linked_worktree":true}}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if ctx.PluginID != "bbotiroff.herdr-review-me" || ctx.WorkspaceID != "w3" || ctx.TabID != "w3:t1" || ctx.FocusedPaneID != "w3:p1" {
		t.Errorf("ctx = %+v", ctx)
	}
	if got := ctx.RepoDir(); got != "/repo/sub" {
		t.Errorf("RepoDir = %q, want the focused pane's directory", got)
	}
}

func TestLoadContext_FallsBackToScopeVariables(t *testing.T) {
	ctx, err := herdr.LoadContext(env(map[string]string{
		"HERDR_WORKSPACE_ID": "w5",
		"HERDR_TAB_ID":       "w5:t2",
		"HERDR_PANE_ID":      "w5:p4",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if ctx.WorkspaceID != "w5" || ctx.TabID != "w5:t2" || ctx.FocusedPaneID != "w5:p4" {
		t.Errorf("ctx = %+v", ctx)
	}
}

func TestLoadContext_RejectsBrokenJSON(t *testing.T) {
	if _, err := herdr.LoadContext(env(map[string]string{"HERDR_PLUGIN_CONTEXT_JSON": `{"workspace_id":`})); err == nil {
		t.Error("want an error for malformed context JSON")
	}
}
