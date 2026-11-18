package herdr

// Typed wrappers for the socket methods the plugin uses. Field names follow
// `herdr api schema` for protocol 22 (Herdr 0.9.5).

// Pane is the part of Herdr's pane record the plugin reads.
type Pane struct {
	PaneID      string `json:"pane_id"`
	TabID       string `json:"tab_id"`
	WorkspaceID string `json:"workspace_id"`
	Focused     bool   `json:"focused"`
	Agent       string `json:"agent"`
	AgentStatus string `json:"agent_status"`
	Cwd         string `json:"cwd"`
}

// Process is one foreground process of a pane.
type Process struct {
	PID  int      `json:"pid"`
	Name string   `json:"name"`
	Argv []string `json:"argv"`
	// Argv0 is the first word of the command line, or the whole of it when
	// Herdr could not split it into Argv.
	Argv0 string `json:"argv0"`
	Cwd   string `json:"cwd"`
}

// OpenParams are the arguments of plugin.pane.open.
type OpenParams struct {
	PluginID   string            `json:"plugin_id"`
	Entrypoint string            `json:"entrypoint"`
	Placement  string            `json:"placement,omitempty"`
	Focus      bool              `json:"focus"`
	Env        map[string]string `json:"env,omitempty"`
}

// Agent is a pane as Herdr's agent list describes it.
type Agent struct {
	PaneID      string `json:"pane_id"`
	TabID       string `json:"tab_id"`
	WorkspaceID string `json:"workspace_id"`
	Kind        string `json:"agent"` // "claude", "codex", ...; empty when no agent is in the pane
	Name        string `json:"name"`
	Status      string `json:"agent_status"` // idle, working, blocked, done or unknown
	// LaunchPending is set while an agent Herdr started is still coming up.
	LaunchPending bool `json:"launch_pending"`
}

type paneTarget struct {
	PaneID string `json:"pane_id"`
}

// AgentList returns the agents of the session.
func (c *Client) AgentList() ([]Agent, error) {
	var result struct {
		Agents []Agent `json:"agents"`
	}
	err := c.Call("agent.list", nil, &result)
	return result.Agents, err
}

// AgentGet returns one agent as it is right now. target is its pane id.
func (c *Client) AgentGet(target string) (Agent, error) {
	var result struct {
		Agent Agent `json:"agent"`
	}
	err := c.Call("agent.get", map[string]string{"target": target}, &result)
	return result.Agent, err
}

// Paste puts text into a pane's input as one paste and submits nothing.
//
// It uses pane.send_input with text only. Tried against Herdr 0.9.5: the
// text arrives as a single bracketed paste and stays in the input, whereas
// pane.send_text types it, so that every line break acts as Enter. The
// request has no "keys" field, which is the only way send_input presses one.
//
// The caller must have removed control characters from text: a paste-end
// sequence inside it would end the paste early.
func (c *Client) Paste(paneID, text string) error {
	return c.Call("pane.send_input", struct {
		PaneID string `json:"pane_id"`
		Text   string `json:"text"`
	}{paneID, text}, nil)
}

// PaneList returns the panes of one workspace.
func (c *Client) PaneList(workspaceID string) ([]Pane, error) {
	var result struct {
		Panes []Pane `json:"panes"`
	}
	err := c.Call("pane.list", map[string]string{"workspace_id": workspaceID}, &result)
	return result.Panes, err
}

// PaneGet returns one pane.
func (c *Client) PaneGet(paneID string) (Pane, error) {
	var result struct {
		Pane Pane `json:"pane"`
	}
	err := c.Call("pane.get", paneTarget{paneID}, &result)
	return result.Pane, err
}

// PaneProcesses returns the foreground processes running in a pane.
func (c *Client) PaneProcesses(paneID string) ([]Process, error) {
	var result struct {
		Info struct {
			Processes []Process `json:"foreground_processes"`
		} `json:"process_info"`
	}
	err := c.Call("pane.process_info", paneTarget{paneID}, &result)
	return result.Info.Processes, err
}

// PluginPaneOpen launches a manifest [[panes]] entrypoint and returns its pane.
func (c *Client) PluginPaneOpen(params OpenParams) (Pane, error) {
	var result struct {
		PluginPane struct {
			Pane Pane `json:"pane"`
		} `json:"plugin_pane"`
	}
	err := c.Call("plugin.pane.open", params, &result)
	return result.PluginPane.Pane, err
}

// PluginPaneClose closes a plugin-owned pane.
func (c *Client) PluginPaneClose(paneID string) error {
	return c.Call("plugin.pane.close", paneTarget{paneID}, nil)
}

// PluginPaneFocus moves focus to a plugin-owned pane.
func (c *Client) PluginPaneFocus(paneID string) error {
	return c.Call("plugin.pane.focus", paneTarget{paneID}, nil)
}
