package uitest

import (
	"fmt"
	"io"
	"regexp"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
)

// FakeSource is a repository with fixed contents that records what it was asked.
type FakeSource struct {
	ChangeLists map[git.Kind][]git.Change
	Errs        map[git.Kind]error
	Base        string
	BaseErr     error
	BranchList  []string
	Commits     []git.Commit
	Turn        *git.Turn

	Patches  map[string]string // path -> the diff git would print for it
	DiffErrs map[string]error
	// path -> what asking for the whole file answers instead of its patch,
	// such as git.ErrTooLarge for a file only Diff can show.
	WholeErrs map[string]error
	// "<status> <path>" -> diff, for the rare list with one path twice.
	PatchesByStatus map[string]string
	// path -> the diff of what is staged of it, for a file listed on both sides.
	StagedPatches map[string]string

	// Staging: what was asked for, and what this repository answers.
	StageCalls, UnstageCalls [][]string
	Refuse                   map[string]string // path -> why it will not be staged
	StageErr                 error
	AfterStage               func() // runs when staging was asked for, before it answers

	// Committing: what was asked for, and what this repository answers.
	Made       []string // the messages of the commits made
	CommitErr  error
	CommitGate chan struct{} // when set, Commit waits for it to close
	Hooks      git.HookReport
	HooksAsked int
	Confirmed  []string // the fingerprint each commit was asked to check
	Differs    []string // files the next commit reports as not what was confirmed
	AfterAsk   func()   // runs when the hooks are asked for, as the final question opens

	// What git and the hooks print, written as the commit starts, before it
	// waits for CommitGate.
	CommitOutput string

	Asked     []git.Scope
	BaseAsked int
	DiffAsked []string
}

func (f *FakeSource) Diff(scope git.Scope, change git.Change) ([]byte, error) {
	f.DiffAsked = append(f.DiffAsked, change.Path)
	if err := f.DiffErrs[change.Path]; err != nil {
		return nil, err
	}
	if patch, ok := f.PatchesByStatus[string(change.Status)+" "+change.Path]; ok {
		return []byte(patch), nil
	}
	if patch, ok := f.StagedPatches[change.Path]; ok && change.Staged {
		return []byte(patch), nil
	}
	return []byte(f.Patches[change.Path]), nil
}

// WholeDiff answers with the same patches as Diff: a test that needs the
// whole file sets a patch that holds it (see WholePatch).
func (f *FakeSource) WholeDiff(scope git.Scope, change git.Change) ([]byte, error) {
	if err := f.WholeErrs[change.Path]; err != nil {
		f.DiffAsked = append(f.DiffAsked, change.Path)
		return nil, err
	}
	return f.Diff(scope, change)
}

func (f *FakeSource) Name() string { return "my-project" }

// StagedPrint fingerprints what is staged: each staged entry and its diff.
func (f *FakeSource) StagedPrint() (string, error) {
	var b strings.Builder
	for _, change := range f.ChangeLists[git.Uncommitted] {
		if change.Staged {
			patch := f.Patches[change.Path]
			if staged, ok := f.StagedPatches[change.Path]; ok {
				patch = staged
			}
			fmt.Fprintf(&b, "%c %s %s\n%s\n", change.Status, change.Path, change.OldPath, patch)
		}
	}
	return b.String(), nil
}

func (f *FakeSource) CommitStaged(message, confirmed string, out io.Writer) (git.Committed, error) {
	if out != nil && f.CommitOutput != "" {
		io.WriteString(out, f.CommitOutput)
	}
	if f.CommitGate != nil {
		<-f.CommitGate
	}
	f.Confirmed = append(f.Confirmed, confirmed)
	if now, _ := f.StagedPrint(); confirmed != now {
		return git.Committed{}, git.ErrStagedChanged
	}
	f.Made = append(f.Made, message)
	if f.CommitErr != nil {
		return git.Committed{}, f.CommitErr
	}
	subject, _, _ := strings.Cut(message, "\n")
	// What git does: the staged changes are now the last commit.
	var left []git.Change
	for _, change := range f.ChangeLists[git.Uncommitted] {
		if !change.Staged {
			left = append(left, change)
		}
	}
	f.ChangeLists[git.Uncommitted] = left
	return git.Committed{Hash: "abc1234def5678", Subject: subject, Differs: f.Differs}, nil
}

func (f *FakeSource) CommitHooks() (git.HookReport, error) {
	f.HooksAsked++
	if f.AfterAsk != nil {
		f.AfterAsk()
	}
	return f.Hooks, nil
}

func (f *FakeSource) Stage(paths []string) ([]git.Refusal, error) {
	f.StageCalls = append(f.StageCalls, append([]string(nil), paths...))
	return f.Move(paths, true)
}

func (f *FakeSource) Unstage(paths []string) ([]git.Refusal, error) {
	f.UnstageCalls = append(f.UnstageCalls, append([]string(nil), paths...))
	return f.Move(paths, false)
}

// Move does to the uncommitted list what git would: the named files change
// sides, and a file that was on both sides is on one.
func (f *FakeSource) Move(paths []string, staged bool) ([]git.Refusal, error) {
	if f.AfterStage != nil {
		f.AfterStage()
	}
	if f.StageErr != nil {
		return nil, f.StageErr
	}
	var refused []git.Refusal
	list := append([]git.Change(nil), f.ChangeLists[git.Uncommitted]...)
	for _, path := range paths {
		if why, no := f.Refuse[path]; no {
			refused = append(refused, git.Refusal{Path: path, Reason: why})
			continue
		}
		for i := range list {
			if list[i].Path != path {
				continue
			}
			list[i].Staged = staged
			switch {
			case staged && list[i].Status == '?':
				list[i].Status = 'A'
			case !staged && list[i].Status == 'A':
				list[i].Status = '?'
			}
		}
	}
	seen := map[string]bool{}
	var merged []git.Change
	for _, change := range list {
		key := fmt.Sprint(change.Staged, " ", change.Path)
		if !seen[key] {
			seen[key] = true
			merged = append(merged, change)
		}
	}
	f.ChangeLists[git.Uncommitted] = merged
	return refused, nil
}

func (f *FakeSource) Changes(scope git.Scope) ([]git.Change, error) {
	f.Asked = append(f.Asked, scope)
	return f.ChangeLists[scope.Kind], f.Errs[scope.Kind]
}

func (f *FakeSource) DefaultBase() (string, error) {
	f.BaseAsked++
	return f.Base, f.BaseErr
}

func (f *FakeSource) Branches() ([]string, error) { return f.BranchList, nil }

func (f *FakeSource) Log(limit int) ([]git.Commit, error) { return f.Commits, nil }

func (f *FakeSource) LastTurn() (git.Turn, bool, error) {
	if f.Turn == nil {
		return git.Turn{}, false, nil
	}
	return *f.Turn, true, nil
}

func (f *FakeSource) Last() git.Scope { return f.Asked[len(f.Asked)-1] }

func NewSource() *FakeSource {
	return &FakeSource{
		ChangeLists: map[git.Kind][]git.Change{
			git.Uncommitted: {
				{Status: 'M', Path: "a.go"},
				{Status: '?', Path: "new.txt"},
				{Status: 'R', Path: "renamed.go", OldPath: "old.go"},
			},
			git.Branch:   {{Status: 'A', Path: "feature.go"}},
			git.LastTurn: {{Status: 'D', Path: "gone.go"}},
			git.Commits:  {{Status: 'M', Path: "committed.go"}},
		},
		Errs:     map[git.Kind]error{},
		DiffErrs: map[string]error{},
		Patches: map[string]string{
			"a.go": "diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n" +
				"@@ -1,4 +1,4 @@ package a\n" +
				" package a\n \n-func old() int { return 1 }\n+func renewed() int { return 2 }\n // end of first hunk\n" +
				"@@ -20,3 +20,4 @@ func later() {\n" +
				" \tkeep()\n+\tadded()\n \tdone()\n }\n",
			"new.txt":    "@@ -0,0 +1,2 @@\n+brand new first line\n+brand new second line\n",
			"renamed.go": "diff --git a/old.go b/renamed.go\nsimilarity index 100%\nrename from old.go\nrename to renamed.go\n",
		},
		Base:       "origin/main",
		BranchList: []string{"develop", "main", "origin/develop", "origin/main"},
		Commits: []git.Commit{
			{Hash: strings.Repeat("c", 40), Short: "ccccccc", Date: "2026-11-11", Author: "Me", Subject: "newest change"},
			{Hash: strings.Repeat("b", 40), Short: "bbbbbbb", Date: "2026-11-10", Author: "Me", Subject: "middle change"},
			{Hash: strings.Repeat("a", 40), Short: "aaaaaaa", Date: "2026-11-09", Author: "Me", Subject: "oldest change"},
		},
	}
}

// Start returns a model that has loaded its first scope on an 80x20 terminal.
func Start(src *FakeSource, opts ui.Options) *ui.Model {
	if opts.Version == "" {
		opts.Version = "0.1.0"
	}
	m := ui.New(src, opts)
	m.Update(tty.Resize{Width: 80, Height: 20})
	m.Init()
	return m
}

var NamedKeys = map[string]bool{
	"enter": true, "esc": true, "tab": true, "backspace": true, "up": true, "down": true,
	"pgup": true, "pgdn": true, "home": true, "end": true, "left": true, "right": true, "delete": true,
}

// Press sends keys: a named key, "ctrl+x", or each character of anything else.
func Press(m *ui.Model, keys ...string) (quit bool) {
	for _, key := range keys {
		switch {
		case NamedKeys[key]:
			quit = m.Update(tty.Key{Name: key})
		case strings.HasPrefix(key, "ctrl+"):
			quit = m.Update(tty.Key{Rune: rune(key[len("ctrl+")]), Ctrl: true})
		default:
			for _, r := range key {
				quit = m.Update(tty.Key{Rune: r})
			}
		}
	}
	return quit
}

// Screen is what the view shows, one string per row, without styles.
func Screen(m *ui.Model) []string {
	var rows []string
	for _, line := range m.View() {
		var row strings.Builder
		for _, span := range line.Spans {
			row.WriteString(span.Text)
		}
		rows = append(rows, row.String())
	}
	return rows
}

func ScreenText(m *ui.Model) string { return strings.Join(Screen(m), "\n") }

func WantOnScreen(t *testing.T, m *ui.Model, wants ...string) {
	t.Helper()
	text := ScreenText(m)
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Errorf("screen does not show %q:\n%s", want, text)
		}
	}
}

func WantNotOnScreen(t *testing.T, m *ui.Model, unwanted ...string) {
	t.Helper()
	text := ScreenText(m)
	for _, s := range unwanted {
		if strings.Contains(text, s) {
			t.Errorf("screen shows %q:\n%s", s, text)
		}
	}
}

var ColourCodes = regexp.MustCompile(`\x1b\[[0-9;]*m`)

// Drawn is what actually reaches a terminal of the given width: each row cut
// or padded to fit, without styles.
func Drawn(m *ui.Model, width int) []string {
	var rows []string
	for _, line := range m.View() {
		rows = append(rows, ColourCodes.ReplaceAllString(line.Render(width), ""))
	}
	return rows
}

// A review pane is usually one of two or three panes side by side.
const Narrow = 36
