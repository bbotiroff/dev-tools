// Package app implements what the manifest's actions do. Actions run detached
// with no terminal, so each one only asks Herdr to open, focus or close the
// review pane.
package app

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

const (
	// PaneEntrypoint is the [[panes]] id in herdr-plugin.toml.
	PaneEntrypoint = "review"
	// PaneCommand is the subcommand that entrypoint runs.
	PaneCommand = "pane"
	// RepoDirEnv tells the pane which directory to review.
	RepoDirEnv = "REVIEW_ME_REPO_DIR"
)

// API is the part of the Herdr client the actions use.
type API interface {
	PaneList(workspaceID string) ([]herdr.Pane, error)
	PaneProcesses(paneID string) ([]herdr.Process, error)
	PluginPaneOpen(herdr.OpenParams) (herdr.Pane, error)
	PluginPaneClose(paneID string) error
	PluginPaneFocus(paneID string) error
}

// Actions carries what toggle, open and close need.
type Actions struct {
	API  API
	Ctx  herdr.Context
	Self string // path of this binary, used to recognise our own pane
}

// Toggle closes the review pane of the current tab, or opens one if there is none.
func (a Actions) Toggle() error {
	paneID, err := a.reviewPane()
	if err != nil {
		return err
	}
	if paneID != "" {
		return a.API.PluginPaneClose(paneID)
	}
	return a.open()
}

// Open focuses the review pane of the current tab, or opens one if there is none.
func (a Actions) Open() error {
	paneID, err := a.reviewPane()
	if err != nil {
		return err
	}
	if paneID != "" {
		return a.API.PluginPaneFocus(paneID)
	}
	return a.open()
}

// Close closes the review pane of the current tab, if there is one.
func (a Actions) Close() error {
	paneID, err := a.reviewPane()
	if err != nil || paneID == "" {
		return err
	}
	return a.API.PluginPaneClose(paneID)
}

// open asks for the review as an overlay: it covers the whole tab, and Herdr
// puts the layout and the focus back when it closes. An overlay is still a
// pane of the tab it covers, which is what reviewPane and the send checks
// rely on. Herdr decides which pane it covers, always the active one, and
// refuses a request that names a pane.
func (a Actions) open() error {
	params := herdr.OpenParams{
		PluginID:   a.Ctx.PluginID,
		Entrypoint: PaneEntrypoint,
		Placement:  "overlay",
		Focus:      true,
	}
	if dir := a.Ctx.RepoDir(); dir != "" {
		params.Env = map[string]string{RepoDirEnv: dir}
	}
	_, err := a.API.PluginPaneOpen(params)
	return err
}

// reviewPane returns the id of the review pane in the current tab, or "".
//
// Herdr cannot list a plugin's panes, and an id says nothing about what a
// pane holds: one remembered from an earlier run may be gone, or may be a
// pane the review was never in. So no id is remembered. Every pane of the tab
// is asked what it is running, and only one running this very binary's pane
// entrypoint counts.
func (a Actions) reviewPane() (string, error) {
	if a.Ctx.WorkspaceID == "" || a.Ctx.TabID == "" {
		return "", errors.New("Herdr did not say which workspace and tab this action was invoked in")
	}
	panes, err := a.API.PaneList(a.Ctx.WorkspaceID)
	if err != nil {
		return "", err
	}
	for _, pane := range panes {
		if pane.TabID != a.Ctx.TabID {
			continue
		}
		processes, err := a.API.PaneProcesses(pane.PaneID)
		if err != nil {
			var gone *herdr.Error
			if errors.As(err, &gone) {
				continue // the pane closed between the list and this lookup
			}
			return "", err
		}
		for _, process := range processes {
			if a.isReviewProcess(process) {
				return pane.PaneID, nil
			}
		}
	}
	return "", nil
}

func (a Actions) isReviewProcess(process herdr.Process) bool {
	if len(process.Argv) < 2 || process.Argv[1] != PaneCommand {
		return false
	}
	exe := process.Argv[0]
	if !filepath.IsAbs(exe) {
		if process.Cwd == "" {
			return false
		}
		exe = filepath.Join(process.Cwd, exe)
	}
	// Only look at a file that already carries our binary's name.
	if filepath.Base(exe) != filepath.Base(a.Self) {
		return false
	}
	self, err := os.Stat(a.Self)
	if err != nil {
		return false
	}
	other, err := os.Stat(exe)
	if err != nil {
		return false
	}
	return os.SameFile(self, other)
}
