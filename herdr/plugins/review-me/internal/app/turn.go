package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// staleStatus is how old a saved status may be before it is disregarded.
const staleStatus = 12 * time.Hour

// PaneGetter is the part of the Herdr client the turn hook uses.
type PaneGetter interface {
	PaneGet(paneID string) (herdr.Pane, error)
}

// TurnHook serves the manifest's [[events]] entry. Herdr runs it on every
// agent status change; it records the working tree whenever an agent starts a
// turn, so that the last-turn scope has something to compare against.
type TurnHook struct {
	Panes    PaneGetter
	DataRoot string // the plugin's data folder
	Now      func() time.Time
}

type savedStatus struct {
	Status string    `json:"status"`
	At     time.Time `json:"at"`
}

// Handle processes one pane.agent_status_changed event and reports what it
// did, for the plugin log.
func (h TurnHook) Handle(ctx context.Context, eventJSON string) (string, error) {
	var event struct {
		Data struct {
			PaneID string `json:"pane_id"`
			Status string `json:"agent_status"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(eventJSON), &event); err != nil {
		return "", fmt.Errorf("HERDR_PLUGIN_EVENT_JSON: %w", err)
	}
	paneID, status := event.Data.PaneID, event.Data.Status
	if paneID == "" || status == "" {
		return "", errors.New("HERDR_PLUGIN_EVENT_JSON: the event names no pane or no status")
	}
	if h.DataRoot == "" {
		return "", errors.New("HERDR_PLUGIN_CONFIG_DIR is not set, so there is nowhere to record turns")
	}
	now := h.Now()

	// The event does not say what the status was before, so remember it.
	previous, err := h.swapStatus(paneID, status, now)
	if err != nil {
		return "", err
	}
	transition := fmt.Sprintf("%s: %s -> %s", paneID, orUnknown(previous), status)

	// A turn begins when an agent starts working. Going from blocked back to
	// working is the user answering a prompt in the middle of a turn.
	if status != "working" || previous == "working" || previous == "blocked" {
		return transition, nil
	}
	pane, err := h.Panes.PaneGet(paneID)
	if err != nil {
		return "", err
	}
	if pane.Cwd == "" {
		return transition + "; the pane has no directory", nil
	}
	repo, err := git.Open(ctx, pane.Cwd, h.DataRoot)
	if errors.Is(err, git.ErrNotARepo) {
		return transition + "; not a git repository: " + pane.Cwd, nil
	}
	if err != nil {
		return "", err
	}
	turn, err := repo.StartTurn(ctx, paneID, now)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s; turn started in %s (snapshot %s)", transition, repo.Root, turn.Tree[:12]), nil
}

// swapStatus saves a pane's new status and returns the last known one before
// it, or "" if there is none recent enough to trust.
func (h TurnHook) swapStatus(paneID, status string, now time.Time) (string, error) {
	dir := filepath.Join(h.DataRoot, "agents")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, safeName(paneID)+".json")

	previous := ""
	if encoded, err := os.ReadFile(path); err == nil {
		var saved savedStatus
		if json.Unmarshal(encoded, &saved) == nil && now.Sub(saved.At) <= staleStatus {
			previous = saved.Status
		}
	}
	// "unknown" means Herdr could not classify the agent for a moment. It
	// appears between real states, so it is not remembered: what matters for
	// the next event is the last state that was actually known.
	if status == "unknown" {
		return previous, nil
	}

	encoded, err := json.Marshal(savedStatus{Status: status, At: now})
	if err != nil {
		return "", err
	}
	temp := path + ".tmp"
	if err := os.WriteFile(temp, encoded, 0o600); err != nil {
		return "", err
	}
	if err := os.Rename(temp, path); err != nil {
		return "", err
	}
	os.Chtimes(path, now, now) // a file's age is how pruneStatuses judges it
	pruneStatuses(dir, now)
	return previous, nil
}

// pruneStatuses deletes status files too old to be trusted. Herdr never reuses
// a pane id, so these belong to panes that are long gone.
func pruneStatuses(dir string, now time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil || entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		if now.Sub(info.ModTime()) > staleStatus {
			os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}

// safeName turns a pane id such as "w3:p1" into a file name. Anything that is
// not a letter, digit, underscore or hyphen becomes an underscore, so an id
// can never name a path outside the folder.
func safeName(id string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '_', r == '-':
			return r
		}
		return '_'
	}, id)
}

func orUnknown(status string) string {
	if status == "" {
		return "(none)"
	}
	return status
}
