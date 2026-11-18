package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/config"
)

func writeConfig(t *testing.T, content string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestLoad_DefaultsWhenThereIsNoFile(t *testing.T) {
	for _, dir := range []string{"", t.TempDir()} {
		cfg, err := config.Load(dir)
		if err != nil {
			t.Fatalf("Load(%q): %v", dir, err)
		}
		if cfg.DefaultScope != "uncommitted" || cfg.BaseBranch != "" {
			t.Errorf("Load(%q) = %+v, want the defaults", dir, cfg)
		}
	}
}

func TestLoad_SettingsAreRead(t *testing.T) {
	cfg, err := config.Load(writeConfig(t, "default_scope = \"last-turn\"\nbase_branch = \"origin/develop\"\n"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DefaultScope != "last-turn" || cfg.BaseBranch != "origin/develop" {
		t.Errorf("cfg = %+v", cfg)
	}
}

func TestLoad_AnEmptyFileGivesDefaults(t *testing.T) {
	cfg, err := config.Load(writeConfig(t, "# nothing set\n"))
	if err != nil || cfg.DefaultScope != "uncommitted" {
		t.Errorf("cfg = %+v, err = %v", cfg, err)
	}
}

func TestLoad_EveryAllowedScopeIsAccepted(t *testing.T) {
	for _, scope := range []string{"uncommitted", "branch", "last-turn"} {
		if _, err := config.Load(writeConfig(t, "default_scope = \""+scope+"\"\n")); err != nil {
			t.Errorf("default_scope %q: %v", scope, err)
		}
	}
}

func TestLoad_DiffViewAndReviewPrefix(t *testing.T) {
	defaults, err := config.Load("")
	if err != nil || defaults.DiffView != "auto" || defaults.ReviewPrefix != "" {
		t.Errorf("defaults = %+v, err = %v; want diff_view auto and no prefix", defaults, err)
	}

	cfg, err := config.Load(writeConfig(t, "diff_view = \"split\"\nreview_prefix = \"Fix each comment, then run the tests.\"\n"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DiffView != "split" || cfg.ReviewPrefix != "Fix each comment, then run the tests." {
		t.Errorf("cfg = %+v", cfg)
	}

	for _, view := range []string{"auto", "unified", "split"} {
		if _, err := config.Load(writeConfig(t, "diff_view = \""+view+"\"\n")); err != nil {
			t.Errorf("diff_view %q: %v", view, err)
		}
	}
	for _, view := range []string{"side-by-side", ""} {
		_, err := config.Load(writeConfig(t, "diff_view = \""+view+"\"\n"))
		if err == nil || !strings.Contains(err.Error(), "diff_view") {
			t.Errorf("diff_view %q: err = %v, want an error naming the setting", view, err)
		}
	}
}

// A typo must be reported, not silently ignored.
func TestLoad_AnUnknownKeyIsAnError(t *testing.T) {
	_, err := config.Load(writeConfig(t, "defualt_scope = \"branch\"\n"))
	if err == nil || !strings.Contains(err.Error(), "defualt_scope") {
		t.Errorf("err = %v, want it to name the unknown key", err)
	}
}

func TestLoad_ABadScopeIsAnError(t *testing.T) {
	for _, scope := range []string{"commits", "everything", ""} {
		_, err := config.Load(writeConfig(t, "default_scope = \""+scope+"\"\n"))
		if err == nil || !strings.Contains(err.Error(), "default_scope") {
			t.Errorf("default_scope %q: err = %v, want an error naming the setting", scope, err)
		}
	}
}

func TestLoad_MalformedTOMLIsAnError(t *testing.T) {
	dir := writeConfig(t, "default_scope = \n")
	_, err := config.Load(dir)
	if err == nil || !strings.Contains(err.Error(), filepath.Join(dir, "config.toml")) {
		t.Errorf("err = %v, want an error naming the file", err)
	}
}
