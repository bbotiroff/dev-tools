// Command review-me is a Herdr plugin: a pane for reviewing an agent's diff
// and sending line comments back to it. Herdr runs every subcommand; see
// herdr-plugin.toml for which entry runs which.
package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/BurntSushi/toml"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/config"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// The manifest is the single place the plugin's id and version are written.
//
//go:embed herdr-plugin.toml
var manifest string

// configDirEnv is the folder Herdr assigns to the plugin. Settings are read
// from it, and everything the plugin writes goes under its data subfolder.
const configDirEnv = "HERDR_PLUGIN_CONFIG_DIR"

type info struct {
	ID      string `toml:"id"`
	Version string `toml:"version"`
}

func manifestInfo() info {
	var out info
	toml.Decode(manifest, &out) // the manifest is validated by security_test.go
	return out
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "review-me:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	command := ""
	if len(args) > 0 {
		command = args[0]
	}
	switch command {
	case "pane":
		return runPane()
	case "toggle", "open", "close":
		return runAction(command)
	case "on-agent-status":
		return runTurnHook()
	case "version":
		fmt.Println(manifestInfo().Version)
		return nil
	default:
		return errors.New("usage: review-me pane|toggle|open|close|on-agent-status|version (run by Herdr; see README.md)")
	}
}

// runAction serves the manifest's [[actions]].
func runAction(command string) error {
	client, err := herdr.FromEnv(os.Getenv)
	if err != nil {
		return err
	}
	ctx, err := herdr.LoadContext(os.Getenv)
	if err != nil {
		return err
	}
	if ctx.PluginID == "" {
		ctx.PluginID = manifestInfo().ID
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	actions := app.Actions{API: client, Ctx: ctx, Self: self}
	switch command {
	case "toggle":
		return actions.Toggle()
	case "open":
		return actions.Open()
	default:
		return actions.Close()
	}
}

// runTurnHook serves the manifest's [[events]] entry. Its output goes to
// Herdr's plugin log.
func runTurnHook() error {
	client, err := herdr.FromEnv(os.Getenv)
	if err != nil {
		return err
	}
	hook := app.TurnHook{Panes: client, DataRoot: dataRoot(os.Getenv(configDirEnv)), Now: time.Now}
	note, err := hook.Handle(context.Background(), os.Getenv("HERDR_PLUGIN_EVENT_JSON"))
	if err != nil {
		return err
	}
	fmt.Println(note)
	return nil
}

// dataRoot is where the plugin keeps what it writes, or "" outside Herdr.
func dataRoot(configDir string) string {
	if configDir == "" {
		return ""
	}
	return filepath.Join(configDir, "data")
}

// runPane serves the manifest's [[panes]] entry.
func runPane() error {
	model := paneModel(os.Getenv)
	term, err := tty.Open()
	if err != nil {
		return err
	}
	defer term.Close()
	ui.Run(term, model)
	return nil
}

var scopeKinds = map[string]git.Kind{
	"uncommitted": git.Uncommitted,
	"branch":      git.Branch,
	"last-turn":   git.LastTurn,
}

// paneModel builds the pane's screen from the environment Herdr provides.
// Anything that keeps it from showing a repository becomes a message on the
// screen rather than a pane that closes before it can be read.
func paneModel(getenv func(string) string) *ui.Model {
	opts := ui.Options{Version: manifestInfo().Version}
	configDir := getenv(configDirEnv)

	cfg, err := config.Load(configDir)
	if err != nil {
		opts.Problem = err.Error()
		return ui.New(nil, opts)
	}
	opts.DefaultScope = scopeKinds[cfg.DefaultScope]
	opts.BaseBranch = cfg.BaseBranch
	opts.DiffView = cfg.DiffView
	opts.ReviewPrefix = cfg.ReviewPrefix

	// Comments can be sent only from a pane Herdr opened: that is what gives
	// it Herdr's socket and tells it which tab it is in, and so which agent
	// shares it.
	if client, err := herdr.FromEnv(getenv); err == nil {
		opts.Sender = app.Sender{API: client, PaneID: getenv("HERDR_PANE_ID"), TabID: getenv("HERDR_TAB_ID")}
		// While a commit runs, its box asks Herdr what runs in this pane:
		// git, and what your hooks start.
		programs := app.Programs{API: client, PaneID: getenv("HERDR_PANE_ID"), Self: os.Getpid()}
		if self, err := os.Executable(); err == nil {
			programs.Binary = self
		}
		opts.Programs = programs
	}

	dir := getenv(app.RepoDirEnv)
	if dir == "" {
		if ctx, err := herdr.LoadContext(getenv); err == nil {
			dir = ctx.RepoDir()
		}
	}
	if dir == "" {
		opts.Problem = "No directory to review.\n" +
			"Open this pane with the plugin's toggle action from the pane your agent is working in."
		return ui.New(nil, opts)
	}
	repo, err := git.Open(context.Background(), dir, dataRoot(configDir))
	switch {
	case errors.Is(err, git.ErrNotARepo):
		opts.Problem = "Not a git repository: " + dir
		return ui.New(nil, opts)
	case err != nil:
		opts.Problem = err.Error()
		return ui.New(nil, opts)
	}

	// Comments live in the checkout's data folder, or only in memory when the
	// pane runs outside Herdr and has no such folder.
	commentsFile := ""
	if dir := repo.DataDir(); dir != "" {
		commentsFile = filepath.Join(dir, "comments.json")
	}
	if opts.Comments, err = review.Open(commentsFile); err != nil {
		opts.Problem = err.Error()
		return ui.New(nil, opts)
	}
	// The pane, and only the pane, may stage and commit: it changes git's
	// index when you press space in the list, and commits after C, Enter in
	// the message box, and y. The turn hook opens its own handle, without
	// these, and can do neither.
	repo.AllowStaging()
	repo.AllowCommitting()
	// After C and y, the program you picked writes a commit message from the
	// staged diff. This needs no Herdr, so a pane started by hand can too.
	opts.Suggester = &app.Suggester{DataRoot: dataRoot(configDir), Diff: repo.StagedDiff}
	return ui.New(ui.NewSource(repo), opts)
}
