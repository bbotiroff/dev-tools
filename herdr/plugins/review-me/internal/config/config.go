// Package config reads the plugin's settings from config.toml in the folder
// Herdr assigns to the plugin (HERDR_PLUGIN_CONFIG_DIR).
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/BurntSushi/toml"
)

// FileName is the settings file inside the plugin's config folder.
const FileName = "config.toml"

// Config holds every setting the plugin reads. config.example.toml documents
// exactly these.
type Config struct {
	// DefaultScope is the scope the pane opens in: uncommitted, branch or last-turn.
	DefaultScope string `toml:"default_scope"`
	// BaseBranch is what the branch scope compares with; empty means detect it.
	BaseBranch string `toml:"base_branch"`
	// DiffView is how a diff is laid out: auto, unified or split.
	DiffView string `toml:"diff_view"`
	// ReviewPrefix is placed above the comments when they are sent to the agent.
	ReviewPrefix string `toml:"review_prefix"`
}

// Load reads the settings from dir. A missing file, or an empty dir, gives the
// defaults. Unknown settings and bad values are errors, so that a typo is
// reported instead of being silently ignored.
func Load(dir string) (Config, error) {
	cfg := Config{DefaultScope: "uncommitted", DiffView: "auto"}
	if dir == "" {
		return cfg, nil
	}
	path := filepath.Join(dir, FileName)
	content, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return Config{}, err
	}
	meta, err := toml.Decode(string(content), &cfg)
	if err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	if unknown := meta.Undecoded(); len(unknown) > 0 {
		names := make([]string, len(unknown))
		for i, key := range unknown {
			names[i] = key.String()
		}
		return Config{}, fmt.Errorf("%s: unknown setting: %s", path, strings.Join(names, ", "))
	}
	switch cfg.DefaultScope {
	case "uncommitted", "branch", "last-turn":
	default:
		return Config{}, fmt.Errorf("%s: default_scope must be \"uncommitted\", \"branch\" or \"last-turn\", not %q", path, cfg.DefaultScope)
	}
	switch cfg.DiffView {
	case "auto", "unified", "split":
	default:
		return Config{}, fmt.Errorf("%s: diff_view must be \"auto\", \"unified\" or \"split\", not %q", path, cfg.DiffView)
	}
	return cfg, nil
}
