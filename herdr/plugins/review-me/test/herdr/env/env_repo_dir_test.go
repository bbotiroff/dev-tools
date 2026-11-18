package env_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestContext_RepoDir_FallsBackToWorktreeThenWorkspace(t *testing.T) {
	ctx, err := herdr.LoadContext(env(map[string]string{
		"HERDR_PLUGIN_CONTEXT_JSON": `{"workspace_cwd":"/repo","worktree":{"checkout_path":"/repo-wt"}}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := ctx.RepoDir(); got != "/repo-wt" {
		t.Errorf("RepoDir = %q, want the worktree checkout", got)
	}

	ctx, err = herdr.LoadContext(env(map[string]string{"HERDR_PLUGIN_CONTEXT_JSON": `{"workspace_cwd":"/repo"}`}))
	if err != nil {
		t.Fatal(err)
	}
	if got := ctx.RepoDir(); got != "/repo" {
		t.Errorf("RepoDir = %q, want the workspace directory", got)
	}
}
