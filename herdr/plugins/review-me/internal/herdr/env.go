package herdr

import (
	"encoding/json"
	"fmt"
)

// Context is where a plugin command was invoked from, as Herdr describes it in
// HERDR_PLUGIN_CONTEXT_JSON. Every field can be empty.
type Context struct {
	PluginID       string `json:"-"`
	WorkspaceID    string `json:"workspace_id"`
	TabID          string `json:"tab_id"`
	FocusedPaneID  string `json:"focused_pane_id"`
	FocusedPaneCwd string `json:"focused_pane_cwd"`
	WorkspaceCwd   string `json:"workspace_cwd"`
	Worktree       *struct {
		CheckoutPath string `json:"checkout_path"`
	} `json:"worktree"`
}

// LoadContext reads the invocation context from the environment. The context
// JSON is authoritative; the plain HERDR_*_ID variables only fill gaps.
func LoadContext(getenv func(string) string) (Context, error) {
	var ctx Context
	if raw := getenv("HERDR_PLUGIN_CONTEXT_JSON"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &ctx); err != nil {
			return Context{}, fmt.Errorf("HERDR_PLUGIN_CONTEXT_JSON: %w", err)
		}
	}
	ctx.PluginID = getenv("HERDR_PLUGIN_ID")
	if ctx.WorkspaceID == "" {
		ctx.WorkspaceID = getenv("HERDR_WORKSPACE_ID")
	}
	if ctx.TabID == "" {
		ctx.TabID = getenv("HERDR_TAB_ID")
	}
	if ctx.FocusedPaneID == "" {
		ctx.FocusedPaneID = getenv("HERDR_PANE_ID")
	}
	return ctx, nil
}

// RepoDir is the directory to review: where the focused pane (normally the
// agent) is working, else the workspace's worktree checkout, else its root.
func (c Context) RepoDir() string {
	switch {
	case c.FocusedPaneCwd != "":
		return c.FocusedPaneCwd
	case c.Worktree != nil && c.Worktree.CheckoutPath != "":
		return c.Worktree.CheckoutPath
	default:
		return c.WorkspaceCwd
	}
}
