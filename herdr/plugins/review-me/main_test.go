package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/BurntSushi/toml"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

func TestManifestInfo_VersionAndIDComeFromTheManifest(t *testing.T) {
	var onDisk struct {
		ID      string `toml:"id"`
		Version string `toml:"version"`
	}
	if _, err := toml.DecodeFile("herdr-plugin.toml", &onDisk); err != nil {
		t.Fatal(err)
	}
	info := manifestInfo()
	if info.Version == "" || info.Version != onDisk.Version {
		t.Errorf("version = %q, manifest says %q", info.Version, onDisk.Version)
	}
	if info.ID != onDisk.ID {
		t.Errorf("id = %q, manifest says %q", info.ID, onDisk.ID)
	}
}

func TestRun_UnknownCommandIsAnError(t *testing.T) {
	for _, args := range [][]string{nil, {"bogus"}, {"--help"}} {
		if err := run(args); err == nil {
			t.Errorf("run(%v) = nil, want a usage error", args)
		}
	}
}

func TestRun_CommandsThatNeedHerdrFailOutsideIt(t *testing.T) {
	t.Setenv("HERDR_SOCKET_PATH", "")
	for _, command := range []string{"toggle", "open", "close", "on-agent-status"} {
		if err := run([]string{command}); err == nil {
			t.Errorf("run(%s) = nil without a Herdr socket, want an error", command)
		}
	}
}

// paneText builds the pane's model from an environment and returns its screen.
func paneText(t *testing.T, env map[string]string) string {
	t.Helper()
	model := paneModel(func(key string) string { return env[key] })
	model.Update(tty.Resize{Width: 100, Height: 30})
	model.Init()
	return viewText(model)
}

func viewText(model *ui.Model) string {
	var b strings.Builder
	for _, line := range model.View() {
		for _, span := range line.Spans {
			b.WriteString(span.Text)
		}
		b.WriteString("\n")
	}
	return b.String()
}

func gitRepo(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-q", "-b", "main"},
		{"add", "-A"},
		{"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "first"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	return dir
}

func TestPaneModel_ListsTheChangesOfTheDirectoryItWasOpenedFor(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "tracked.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "fresh.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	text := paneText(t, map[string]string{"REVIEW_ME_REPO_DIR": repo, "HERDR_PLUGIN_CONFIG_DIR": t.TempDir()})

	for _, want := range []string{"M  tracked.txt", "A  fresh.txt", filepath.Base(repo)} {
		if !strings.Contains(text, want) {
			t.Errorf("pane does not show %q:\n%s", want, text)
		}
	}
}

func TestPaneModel_FallsBackToTheInvocationContextForItsDirectory(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "fresh.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	text := paneText(t, map[string]string{
		"HERDR_PLUGIN_CONTEXT_JSON": `{"focused_pane_cwd":"` + repo + `"}`,
	})

	if !strings.Contains(text, "A  fresh.txt") {
		t.Errorf("pane does not show the context directory's changes:\n%s", text)
	}
}

func TestPaneModel_OpensInTheConfiguredScope(t *testing.T) {
	repo := gitRepo(t)
	configDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(configDir, "config.toml"), []byte("default_scope = \"last-turn\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	text := paneText(t, map[string]string{"REVIEW_ME_REPO_DIR": repo, "HERDR_PLUGIN_CONFIG_DIR": configDir})

	if !strings.Contains(text, "No turn recorded") {
		t.Errorf("pane did not open in the last-turn scope:\n%s", text)
	}
}

func TestPaneModel_ReportsABadConfigInsteadOfGuessing(t *testing.T) {
	repo := gitRepo(t)
	configDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(configDir, "config.toml"), []byte("defualt_scope = \"branch\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	text := paneText(t, map[string]string{"REVIEW_ME_REPO_DIR": repo, "HERDR_PLUGIN_CONFIG_DIR": configDir})

	if !strings.Contains(text, "defualt_scope") {
		t.Errorf("pane does not report the unknown setting:\n%s", text)
	}
	if strings.Contains(text, "tracked.txt") {
		t.Errorf("pane went ahead despite the bad config:\n%s", text)
	}
}

func TestPaneModel_KeepsCommentsInTheCheckoutsDataFolder(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "tracked.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	configDir := t.TempDir()
	env := map[string]string{"REVIEW_ME_REPO_DIR": repo, "HERDR_PLUGIN_CONFIG_DIR": configDir}
	open := func() *ui.Model {
		model := paneModel(func(key string) string { return env[key] })
		model.Update(tty.Resize{Width: 80, Height: 30})
		model.Init()
		model.Update(tty.Key{Name: "enter"}) // open tracked.txt's diff
		return model
	}

	first := open()
	first.Update(tty.Key{Rune: 'c'})
	for _, r := range "keep me" {
		first.Update(tty.Key{Rune: r})
	}
	first.Update(tty.Key{Name: "enter"})

	saved, _ := filepath.Glob(filepath.Join(configDir, "data", "repos", "*", "comments.json"))
	if len(saved) != 1 {
		t.Fatalf("comments.json files under the data folder: %v, want exactly one", saved)
	}
	if text := viewText(open()); !strings.Contains(text, "keep me") {
		t.Errorf("a reopened pane does not show the saved comment:\n%s", text)
	}

	// A damaged file is reported, not silently replaced by an empty one.
	if err := os.WriteFile(saved[0], []byte("{ not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The path in the message wraps wherever the pane's width puts it, and it
	// holds the test's own temporary folder, so wrapped lines are joined first.
	if text := viewText(open()); !strings.Contains(strings.ReplaceAll(text, "\n ", ""), "comments.json") || strings.Contains(text, "tracked.txt") {
		t.Errorf("a damaged comments file was not reported:\n%s", text)
	}
}

func TestPaneModel_StartedByHandCanReviewButNotSend(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "tracked.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// No HERDR_SOCKET_PATH: the pane was not started by Herdr.
	model := paneModel(func(key string) string {
		return map[string]string{"REVIEW_ME_REPO_DIR": repo}[key]
	})
	model.Update(tty.Resize{Width: 80, Height: 30})
	model.Init()
	model.Update(tty.Key{Name: "enter"})
	model.Update(tty.Key{Rune: 'c'})
	model.Update(tty.Key{Rune: 'x'})
	model.Update(tty.Key{Name: "enter"})

	model.Update(tty.Key{Rune: 's'})

	if text := viewText(model); !strings.Contains(text, "Sending needs Herdr") {
		t.Errorf("pane does not say why it cannot send:\n%s", text)
	}
}

func TestPaneModel_OutsideARepositorySaysSo(t *testing.T) {
	plain := t.TempDir()
	t.Setenv("HOME", t.TempDir())

	text := paneText(t, map[string]string{"REVIEW_ME_REPO_DIR": plain})

	if !strings.Contains(text, "Not a git repository") {
		t.Errorf("pane does not say the directory is not a repository:\n%s", text)
	}
}

func TestPaneModel_WithoutADirectorySaysHowToOpenIt(t *testing.T) {
	text := paneText(t, map[string]string{})

	if !strings.Contains(text, "toggle") {
		t.Errorf("pane does not explain how to open it:\n%s", text)
	}
}

// Inside Herdr, a commit's box asks about the review pane itself, and leaves
// the pane's own process out. Started by hand, there is no one to ask.
func TestPaneModel_WatchesItsOwnPaneWhileACommitRuns(t *testing.T) {
	repo := gitRepo(t)
	inHerdr := map[string]string{"REVIEW_ME_REPO_DIR": repo, "HERDR_SOCKET_PATH": filepath.Join(t.TempDir(), "herdr.sock"),
		"HERDR_PANE_ID": "w3:p2", "HERDR_TAB_ID": "w3:t1"}

	model := paneModel(func(key string) string { return inHerdr[key] })

	programs, ok := model.Opts.Programs.(app.Programs)
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if !ok || programs.PaneID != "w3:p2" || programs.Self != os.Getpid() || programs.Binary != self || programs.API == nil {
		t.Errorf("Programs = %#v, want the review pane w3:p2 asked about, without this process or a copy of it", model.Opts.Programs)
	}

	byHand := paneModel(func(key string) string { return map[string]string{"REVIEW_ME_REPO_DIR": repo}[key] })
	if byHand.Opts.Programs != nil {
		t.Errorf("started by hand, Programs = %#v; want nothing to ask", byHand.Opts.Programs)
	}
}

// engineAnswer runs one engine request and decodes the line it prints.
func engineAnswer(t *testing.T, args ...string) map[string]any {
	t.Helper()
	var out strings.Builder
	if err := runEngine(args, &out); err != nil {
		t.Fatalf("runEngine(%q): %v", args, err)
	}
	if strings.Count(out.String(), "\n") != 1 {
		t.Fatalf("the answer is not one line: %q", out.String())
	}
	var answer map[string]any
	if err := json.Unmarshal([]byte(out.String()), &answer); err != nil {
		t.Fatal(err)
	}
	return answer
}

func TestRunEngine_AnswersARequestWithOneLineOfJSON(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "tracked.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	answer := engineAnswer(t, "changes", repo, t.TempDir(), `{"scope":{"kind":"uncommitted"}}`)

	changes := answer["result"].(map[string]any)["changes"].([]any)
	if answer["ok"] != true || len(changes) != 1 || changes[0].(map[string]any)["path"] != "tracked.txt" {
		t.Errorf("answer = %v", answer)
	}
}

func TestRunEngine_StagesForAStageRequest(t *testing.T) {
	repo := gitRepo(t)
	if err := os.WriteFile(filepath.Join(repo, "tracked.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	answer := engineAnswer(t, "stage", repo, t.TempDir(), `{"paths":["tracked.txt"]}`)

	cmd := exec.Command("git", "diff", "--cached", "--name-only")
	cmd.Dir = repo
	staged, _ := cmd.Output()
	if answer["ok"] != true || strings.TrimSpace(string(staged)) != "tracked.txt" {
		t.Errorf("answer = %v, staged = %q", answer, staged)
	}
}

func TestRunEngine_ProblemsAreAnswersNotCrashes(t *testing.T) {
	repo := gitRepo(t)
	for _, call := range []struct {
		args []string
		kind string
	}{
		{[]string{"push", repo, t.TempDir(), "{}"}, "bad_request"},
		{[]string{"changes", repo, "relative/config", "{}"}, "bad_request"},
		{[]string{"changes", t.TempDir(), t.TempDir(), `{"scope":{"kind":"uncommitted"}}`}, "not_a_repo"},
	} {
		if answer := engineAnswer(t, call.args...); answer["ok"] != false || answer["kind"] != call.kind {
			t.Errorf("%q: answer = %v, want kind %s", call.args, answer, call.kind)
		}
	}
}

func TestRunEngine_NeedsExactlyFourArguments(t *testing.T) {
	var out strings.Builder
	if err := runEngine([]string{"changes"}, &out); err == nil || out.Len() != 0 {
		t.Errorf("err = %v, printed %q", err, out.String())
	}
}
