// Package engine answers the review pane of the Herdr desktop app (the GUI
// mod in herdr/gui/mods/review-me). The mod draws the screen and handles the
// keys; for everything it needs from the repository it runs this binary once,
// as `review-me engine <request> <json>`, and reads one JSON answer.
//
// The engine adds no ability of its own. It answers with the same git, diff,
// highlight, review and harness code the terminal pane uses, and the same
// handles: main.go allows staging only for the stage and unstage requests,
// and committing only for the commit request, each made after the person's
// key press in the mod.
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/config"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/highlight"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Requests lists every request the engine answers, in the order README.md
// describes them.
var Requests = []string{
	"open", "changes", "diff", "branches", "log", "last-turn", "start-turn",
	"comments", "comment-add", "comment-update", "comment-delete", "comments-mark-sent", "comments-clear-sent", "payload",
	"stage", "unstage",
	"programs", "choose", "prepare", "suggest", "discard", "hooks", "staged-print", "commit",
}

// StagingRequest reports whether a request writes git's index: main.go allows staging
// for these alone.
func StagingRequest(request string) bool { return request == "stage" || request == "unstage" }

// CommittingRequest reports whether a request makes a commit: main.go allows
// committing for this one alone.
func CommittingRequest(request string) bool { return request == "commit" }

// Deps is what a request is answered from. main.go opens them.
type Deps struct {
	Repo     *git.Repo
	Config   config.Config
	DataRoot string // the plugin's data folder; "" keeps comments in memory and records no turns
	// Find lists the programs that can suggest a commit message; nil means harness.Find.
	Find func() []harness.Program
	// Write runs one; nil means the program's own Write.
	Write func(ctx context.Context, p harness.Program, dir, request string) (string, error)
	Now   func() time.Time
}

// Answer is what the engine prints: the result, or why there is none.
type Answer struct {
	OK     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
	// Kind names an error the mod handles: not_a_repo, too_large, no_turn,
	// busy, no_base, exit, nothing_staged, no_suggestion, bad_request.
	Kind   string `json:"kind,omitempty"`
	Code   int    `json:"code,omitempty"`   // kind exit: git's exit status
	Stderr string `json:"stderr,omitempty"` // kind exit: what git, or a hook, printed
	// Fix, for a commit git or your hooks refused, is what the mod pastes
	// into the agent's input if the person sends it: review.HookPayload.
	Fix string `json:"fix,omitempty"`
}

// Write prints the answer for a result or an error as one line of JSON.
func Write(w io.Writer, result any, err error) error {
	answer := Answer{OK: err == nil, Result: result}
	if err != nil {
		answer.Result = nil
		answer.Error, answer.Kind = err.Error(), kindOf(err)
		var exit *git.ExitError
		if errors.As(err, &exit) {
			answer.Code, answer.Stderr = exit.Code, exit.Stderr
		}
		var refused refusedCommit
		if errors.As(err, &refused) {
			answer.Fix = refused.fix
		}
	}
	encoded, err := json.Marshal(answer)
	if err != nil {
		return err
	}
	_, err = w.Write(append(encoded, '\n'))
	return err
}

// BadRequest is a request the engine cannot make sense of.
type BadRequest struct{ Reason string }

func (e BadRequest) Error() string { return e.Reason }

func kindOf(err error) string {
	var bad BadRequest
	var exit *git.ExitError
	switch {
	case errors.As(err, &bad):
		return "bad_request"
	case errors.Is(err, git.ErrNotARepo):
		return "not_a_repo"
	case errors.Is(err, git.ErrTooLarge):
		return "too_large"
	case errors.Is(err, git.ErrNoTurn):
		return "no_turn"
	case errors.Is(err, git.ErrBusy):
		return "busy"
	case errors.Is(err, git.ErrNoBase):
		return "no_base"
	case errors.Is(err, app.ErrNothingStaged):
		return "nothing_staged"
	case errors.Is(err, app.ErrNoSuggestion):
		return "no_suggestion"
	case errors.As(err, &exit):
		return "exit"
	}
	return ""
}

// Handle answers one request. params is the request's JSON object.
func Handle(ctx context.Context, request string, params []byte, d Deps) (any, error) {
	var p Params
	if len(params) > 0 {
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, BadRequest{"the request is not valid JSON: " + err.Error()}
		}
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	switch request {
	case "open":
		return Opened{Name: filepath.Base(d.Repo.Root), Root: d.Repo.Root, Config: configOf(d.Config)}, nil
	case "changes":
		return changes(ctx, d, p)
	case "diff":
		return fileDiff(ctx, d, p)
	case "branches":
		return d.Repo.Branches(ctx)
	case "log":
		return commitLog(ctx, d, p)
	case "last-turn":
		turn, ok, err := d.Repo.LastTurn()
		if err != nil || !ok {
			return nil, err
		}
		return turn, nil
	case "start-turn":
		if p.Pane == "" {
			return nil, BadRequest{"start-turn needs the agent's pane"}
		}
		return d.Repo.StartTurn(ctx, p.Pane, d.Now())
	case "comments", "comment-add", "comment-update", "comment-delete", "comments-mark-sent", "comments-clear-sent", "payload":
		return comments(d, request, p)
	case "stage", "unstage":
		return stage(ctx, d, request, p)
	case "programs", "choose", "prepare", "suggest", "discard":
		return suggest(ctx, d, request, p)
	case "hooks":
		return d.Repo.CommitHooks(ctx)
	case "staged-print":
		return d.Repo.StagedPrint(ctx)
	case "commit":
		return commit(ctx, d, p)
	}
	return nil, BadRequest{fmt.Sprintf("unknown request %q", request)}
}

// Params are the fields any request may carry; each reads the ones it needs.
type Params struct {
	Scope   *ScopeJSON   `json:"scope"`
	Change  *ChangeJSON  `json:"change"`
	Paths   []string     `json:"paths"`
	Limit   int          `json:"limit"`
	Pane    string       `json:"pane"`
	Comment *CommentJSON `json:"comment"`
	ID      int          `json:"id"`
	IDs     []int        `json:"ids"`
	Text    string       `json:"text"`
	Name    string       `json:"name"` // choose: the program
	Token   string       `json:"token"`
	Message string       `json:"message"`
	// Confirmed is the staged print the person confirmed the commit for.
	Confirmed string `json:"confirmed"`
}

// ScopeJSON is git.Scope as the mod writes it.
type ScopeJSON struct {
	Kind string `json:"kind"` // uncommitted, branch, last-turn, commits
	Base string `json:"base"`
	From string `json:"from"`
	To   string `json:"to"`
}

var scopeKinds = map[string]git.Kind{"uncommitted": git.Uncommitted, "branch": git.Branch, "last-turn": git.LastTurn, "commits": git.Commits}

func (s *ScopeJSON) scope() (git.Scope, error) {
	if s == nil {
		return git.Scope{}, BadRequest{"the request names no scope"}
	}
	kind, ok := scopeKinds[s.Kind]
	if !ok {
		return git.Scope{}, BadRequest{fmt.Sprintf("unknown scope %q", s.Kind)}
	}
	return git.Scope{Kind: kind, Base: s.Base, From: s.From, To: s.To}, nil
}

// ChangeJSON is git.Change as the mod reads and writes it.
type ChangeJSON struct {
	Status  string `json:"status"`
	Path    string `json:"path"`
	OldPath string `json:"old_path,omitempty"`
	Staged  bool   `json:"staged,omitempty"`
}

func changeJSON(c git.Change) ChangeJSON {
	return ChangeJSON{Status: string(c.Status), Path: c.Path, OldPath: c.OldPath, Staged: c.Staged}
}

func (c *ChangeJSON) change() (git.Change, error) {
	if c == nil || c.Path == "" || len(c.Status) != 1 {
		return git.Change{}, BadRequest{"the request names no changed file"}
	}
	return git.Change{Status: c.Status[0], Path: c.Path, OldPath: c.OldPath, Staged: c.Staged}, nil
}

// Opened answers open.
type Opened struct {
	Name   string     `json:"name"`
	Root   string     `json:"root"`
	Config ConfigJSON `json:"config"`
}

// ConfigJSON is the pane's settings, the same file the terminal pane reads.
type ConfigJSON struct {
	DefaultScope string `json:"default_scope"`
	BaseBranch   string `json:"base_branch"`
	DiffView     string `json:"diff_view"`
	ReviewPrefix string `json:"review_prefix"`
}

func configOf(c config.Config) ConfigJSON {
	return ConfigJSON{DefaultScope: c.DefaultScope, BaseBranch: c.BaseBranch, DiffView: c.DiffView, ReviewPrefix: c.ReviewPrefix}
}

// Listed answers changes.
type Listed struct {
	Changes []ChangeJSON `json:"changes"`
	// Base is what the branch scope compared with.
	Base string `json:"base,omitempty"`
	// StagedPrint fingerprints what is staged, in the uncommitted scope: a
	// commit is held to it.
	StagedPrint string `json:"staged_print,omitempty"`
	// Turn is the recorded turn the last-turn scope compared with.
	Turn *git.Turn `json:"turn,omitempty"`
}

func changes(ctx context.Context, d Deps, p Params) (any, error) {
	scope, err := p.Scope.scope()
	if err != nil {
		return nil, err
	}
	var out Listed
	if scope.Kind == git.Branch && scope.Base == "" {
		if scope.Base = d.Config.BaseBranch; scope.Base == "" {
			if scope.Base, err = d.Repo.DefaultBase(ctx); err != nil {
				return nil, err
			}
		}
		out.Base = scope.Base
	}
	if scope.Kind == git.LastTurn {
		turn, ok, err := d.Repo.LastTurn()
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, git.ErrNoTurn
		}
		out.Turn = &turn
	}
	list, err := d.Repo.Changes(ctx, scope)
	if err != nil {
		return nil, err
	}
	out.Changes = make([]ChangeJSON, len(list))
	for i, c := range list {
		out.Changes[i] = changeJSON(c)
	}
	if scope.Kind == git.Uncommitted {
		if out.StagedPrint, err = d.Repo.StagedPrint(ctx); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// CommitJSON is one entry of the commit list.
type CommitJSON struct {
	Hash    string `json:"hash"`
	Short   string `json:"short"`
	Date    string `json:"date"`
	Author  string `json:"author"`
	Subject string `json:"subject"`
}

func commitLog(ctx context.Context, d Deps, p Params) (any, error) {
	limit := p.Limit
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	commits, err := d.Repo.Log(ctx, limit)
	if err != nil {
		return nil, err
	}
	out := make([]CommitJSON, len(commits))
	for i, c := range commits {
		out[i] = CommitJSON(c)
	}
	return out, nil
}

// File is one file's diff, laid out as the terminal pane lays it out: the
// whole file with the changes in their places, or the changes alone when the
// whole file is too large.
type File struct {
	Path string `json:"path"`
	// Notice is shown instead of lines: binary, too large, nothing to show,
	// or an error (then Failed).
	Notice   string   `json:"notice,omitempty"`
	Failed   bool     `json:"failed,omitempty"`
	Binary   bool     `json:"binary,omitempty"`
	Partial  bool     `json:"partial,omitempty"` // only the changes are shown
	Notes    []string `json:"notes,omitempty"`
	OneSided bool     `json:"one_sided"` // added or deleted whole: nothing to put side by side
	Hunks    []Hunk   `json:"hunks"`
}

// Hunk is one changed region. Pairs lays it out side by side: each pair is
// the index of a line on the old side and one on the new side, -1 for an
// empty cell.
type Hunk struct {
	OldStart int      `json:"old_start"`
	OldLines int      `json:"old_lines"`
	NewStart int      `json:"new_start"`
	NewLines int      `json:"new_lines"`
	Section  string   `json:"section,omitempty"`
	Lines    []Line   `json:"lines"`
	Pairs    [][2]int `json:"pairs"`
}

// Line is one line of a hunk. Offsets and lengths are in UTF-16 code units,
// the unit JavaScript strings count in.
type Line struct {
	Kind      int    `json:"k"` // 0 context, 1 added, 2 removed
	Old       int    `json:"o,omitempty"`
	New       int    `json:"n,omitempty"`
	Text      string `json:"t"`
	NoNewline bool   `json:"nnl,omitempty"`
	// Syntax is the line's colours: runs of [length, "#rrggbb" or "", italic].
	Syntax [][3]any `json:"hl,omitempty"`
	// Words are the parts of an edited line that changed: [start, end) pairs.
	Words [][2]int `json:"iw,omitempty"`
}

const tooLargeForWhole = "Too large to show whole: only the changes are shown."

func fileDiff(ctx context.Context, d Deps, p Params) (any, error) {
	scope, err := p.Scope.scope()
	if err != nil {
		return nil, err
	}
	change, err := p.Change.change()
	if err != nil {
		return nil, err
	}
	if scope.Kind == git.Branch && scope.Base == "" {
		return nil, BadRequest{"the branch scope needs the base the list was made with"}
	}
	if scope.Kind == git.LastTurn {
		// Listing first marks the files that grew too large to snapshot,
		// which the diff of the last turn leaves out.
		if _, err := d.Repo.Changes(ctx, scope); err != nil {
			return nil, err
		}
	}
	out := File{Path: change.Path, Hunks: []Hunk{}}
	patch, err := d.Repo.WholeDiff(ctx, scope, change)
	if errors.Is(err, git.ErrTooLarge) {
		patch, err = d.Repo.Diff(ctx, scope, change)
		out.Partial = err == nil
	}
	switch {
	case errors.Is(err, git.ErrTooLarge):
		out.Notice = "This file is too large to show."
		return out, nil
	case err != nil:
		out.Notice, out.Failed = err.Error(), true
		return out, nil
	}
	parsed, err := diff.Parse(patch)
	if err != nil {
		out.Notice, out.Failed = "This diff could not be read: "+err.Error(), true
		return out, nil
	}
	out.Binary, out.Notes = parsed.Binary, parsed.Notes
	switch {
	case parsed.Binary:
		out.Notice = "Binary file."
	case len(parsed.Hunks) == 0 && len(parsed.Notes) == 0:
		out.Notice = "Nothing to show: the file is empty or its content did not change."
	}
	if out.Partial {
		out.Notes = append([]string{tooLargeForWhole}, out.Notes...)
	}
	oldName := change.OldPath
	if oldName == "" {
		oldName = change.Path
	}
	hasOld, hasNew := false, false
	colours := highlight.NewBudget() // one time limit for the whole file
	for h := range parsed.Hunks {
		hunk := parsed.Hunks[h]
		lines := hunk.Lines
		index := map[*diff.Line]int{}
		var newSide, oldSide []int
		for i := range lines {
			index[&lines[i]] = i
			hasOld = hasOld || lines[i].Kind != diff.Added
			hasNew = hasNew || lines[i].Kind != diff.Removed
			if lines[i].Kind == diff.Removed {
				oldSide = append(oldSide, i)
			} else {
				newSide = append(newSide, i)
			}
		}
		syntax := make([][][3]any, len(lines))
		colour(colours, change.Path, lines, newSide, syntax)
		colour(colours, oldName, lines, oldSide, syntax)
		words := make([][][2]int, len(lines))
		out.Hunks = append(out.Hunks, Hunk{OldStart: hunk.OldStart, OldLines: hunk.OldLines, NewStart: hunk.NewStart, NewLines: hunk.NewLines, Section: hunk.Section})
		at := &out.Hunks[len(out.Hunks)-1]
		for _, pair := range diff.Pair(hunk) {
			left, right := -1, -1
			if pair.Left != nil {
				left = index[pair.Left]
			}
			if pair.Right != nil {
				right = index[pair.Right]
			}
			at.Pairs = append(at.Pairs, [2]int{left, right})
			if pair.Left == nil || pair.Right == nil || pair.Left == pair.Right {
				continue
			}
			// A removed line and the added line beside it are one line
			// edited: find the words that changed in it.
			if was, now := diff.Inline(pair.Left.Text, pair.Right.Text); was != nil || now != nil {
				words[left], words[right] = utf16Spans(pair.Left.Text, was), utf16Spans(pair.Right.Text, now)
			}
		}
		at.Lines = make([]Line, len(lines))
		for i, line := range lines {
			at.Lines[i] = Line{Kind: int(line.Kind), Old: line.Old, New: line.New, Text: line.Text, NoNewline: line.NoNewline, Syntax: syntax[i], Words: words[i]}
		}
		if at.Pairs == nil {
			at.Pairs = [][2]int{}
		}
	}
	out.OneSided = !(hasOld && hasNew)
	return out, nil
}

// colour highlights some lines of a hunk together, as one block, the way the
// terminal pane does: the new version's lines together, and the old's.
func colour(budget *highlight.Budget, name string, lines []diff.Line, which []int, into [][][3]any) {
	if len(which) == 0 {
		return
	}
	texts := make([]string, len(which))
	for i, at := range which {
		texts[i] = lines[at].Text
	}
	styled, ok := budget.Lines(name, texts)
	if !ok {
		return
	}
	for i, at := range which {
		for _, span := range styled[i] {
			into[at] = append(into[at], [3]any{utf16Len(span.Text), hexOf(span.Style.FG), span.Style.Italic})
		}
	}
}

func hexOf(c tty.Color) string {
	if !c.Set {
		return ""
	}
	return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// utf16Spans turns byte spans of text into UTF-16 spans.
func utf16Spans(text string, spans []diff.Span) [][2]int {
	if spans == nil {
		return nil
	}
	out := make([][2]int, 0, len(spans))
	for _, s := range spans {
		out = append(out, [2]int{utf16Len(text[:s.Start]), utf16Len(text[:s.End])})
	}
	return out
}

// CommentJSON is a new comment as the mod writes it.
type CommentJSON struct {
	Path    string   `json:"path"`
	Side    string   `json:"side"`
	Start   int      `json:"start"`
	End     int      `json:"end"`
	Snippet []string `json:"snippet"`
	Text    string   `json:"text"`
}

func comments(d Deps, request string, p Params) (any, error) {
	file := ""
	if dir := d.Repo.DataDir(); dir != "" {
		file = filepath.Join(dir, "comments.json")
	}
	store, err := review.Open(file)
	if err != nil {
		return nil, err
	}
	switch request {
	case "comment-add":
		c := p.Comment
		switch {
		case c == nil || c.Path == "" || c.Start <= 0 || c.End < c.Start:
			return nil, BadRequest{"comment-add needs a file and the lines it is about"}
		case c.Side != string(review.New) && c.Side != string(review.Old):
			return nil, BadRequest{"a comment's side is new or old"}
		case !utf8.ValidString(c.Text):
			return nil, BadRequest{"a comment's text must be UTF-8"}
		}
		return store.Add(review.Comment{Path: c.Path, Side: review.Side(c.Side), Start: c.Start, End: c.End, Snippet: c.Snippet, Text: c.Text})
	case "comment-update":
		return nil, store.Update(p.ID, p.Text)
	case "comment-delete":
		return nil, store.Delete(p.ID)
	case "comments-mark-sent":
		return nil, store.MarkSent(p.IDs)
	case "comments-clear-sent":
		return nil, store.ClearSent()
	case "payload":
		// The text handed to the agent, made the way the terminal pane makes
		// it: cleaned of every control character but the line break.
		var chosen []review.Comment
		for _, id := range p.IDs {
			for _, c := range store.All() {
				if c.ID == id {
					chosen = append(chosen, c)
				}
			}
		}
		return review.Payload(d.Config.ReviewPrefix, chosen), nil
	}
	all := store.All()
	if all == nil {
		all = []review.Comment{}
	}
	return all, nil
}

// RefusalJSON is a file left out of staging, and why.
type RefusalJSON struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

func stage(ctx context.Context, d Deps, request string, p Params) (any, error) {
	if len(p.Paths) == 0 {
		return nil, BadRequest{request + " needs the files"}
	}
	var refused []git.Refusal
	var err error
	if request == "stage" {
		refused, err = d.Repo.Stage(ctx, p.Paths)
	} else {
		refused, err = d.Repo.Unstage(ctx, p.Paths)
	}
	if err != nil {
		return nil, err
	}
	out := make([]RefusalJSON, len(refused))
	for i, r := range refused {
		out[i] = RefusalJSON{Path: r.Path, Reason: r.Reason}
	}
	return out, nil
}

// ProgramJSON is a program that can suggest a commit message.
type ProgramJSON struct {
	Name     string `json:"name"`
	Title    string `json:"title"`
	Provider string `json:"provider"`
}

// Programs answers programs: what is installed, and the one picked before.
type Programs struct {
	Programs []ProgramJSON `json:"programs"`
	Chosen   string        `json:"chosen,omitempty"`
	Known    []string      `json:"known"` // every program the plugin may run
}

// Prepared answers prepare: what the program would be given.
type Prepared struct {
	Token string `json:"token"` // passed back to suggest
	Lines int    `json:"lines"` // lines of staged diff
	Cut   bool   `json:"cut"`   // only the first 100 KB are sent
}

var tokenPattern = regexp.MustCompile(`^[a-z0-9]{8,40}$`)

// guiFile is a file of the mod's own under the plugin's data folder.
func guiFile(d Deps, kind, token string) (string, error) {
	if d.DataRoot == "" {
		return "", BadRequest{"there is no data folder"}
	}
	if !tokenPattern.MatchString(token) {
		return "", BadRequest{"the token must be 8 to 40 lowercase letters and digits"}
	}
	dir := filepath.Join(d.DataRoot, "gui")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(dir, kind+"-"+token), nil
}

func suggest(ctx context.Context, d Deps, request string, p Params) (any, error) {
	s := &app.Suggester{DataRoot: d.DataRoot, Diff: d.Repo.StagedDiff, Find: d.Find, Write: d.Write}
	program := func(name string) (harness.Program, bool) {
		for _, found := range s.Programs() {
			if found.Name == name {
				return found, true
			}
		}
		return harness.Program{}, false
	}
	switch request {
	case "choose":
		return nil, s.Choose(p.Name)
	case "prepare":
		path, err := guiFile(d, "request", p.Token)
		if err != nil {
			return nil, err
		}
		prepared, err := s.Prepare()
		if err != nil {
			return nil, err
		}
		encoded, err := json.Marshal(prepared)
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(path+".json", encoded, 0o600); err != nil {
			return nil, err
		}
		return Prepared{Token: p.Token, Lines: prepared.Lines, Cut: prepared.Cut}, nil
	case "discard":
		// The question was answered no, or cancelled: the request, which holds
		// the staged diff, is not kept.
		path, err := guiFile(d, "request", p.Token)
		if err != nil {
			return nil, err
		}
		if err := os.Remove(path + ".json"); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		return nil, nil
	case "suggest":
		// The program is given exactly what the question named: the request
		// made by prepare, read back and removed.
		path, err := guiFile(d, "request", p.Token)
		if err != nil {
			return nil, err
		}
		encoded, err := os.ReadFile(path + ".json")
		if err != nil {
			return nil, BadRequest{"no prepared request with that token"}
		}
		os.Remove(path + ".json")
		var prepared harness.Request
		if err := json.Unmarshal(encoded, &prepared); err != nil {
			return nil, err
		}
		chosen, ok := program(p.Name)
		if !ok {
			return nil, BadRequest{fmt.Sprintf("%q is not installed, or not a program the plugin runs", p.Name)}
		}
		return s.Suggest(ctx, chosen, prepared)
	}
	out := Programs{Programs: []ProgramJSON{}, Known: harness.Names()}
	for _, found := range s.Programs() {
		out.Programs = append(out.Programs, ProgramJSON{Name: found.Name, Title: found.Title, Provider: found.Provider})
	}
	if chosen, ok := s.Chosen(); ok {
		out.Chosen = chosen.Name
	}
	return out, nil
}

// CommittedJSON answers commit.
type CommittedJSON struct {
	Hash    string   `json:"hash"`
	Subject string   `json:"subject"`
	Differs []string `json:"differs,omitempty"`
	Warning string   `json:"warning,omitempty"`
}

func commit(ctx context.Context, d Deps, p Params) (any, error) {
	if p.Confirmed == "" {
		return nil, BadRequest{"commit needs the staged print that was confirmed"}
	}
	// What git and the hooks print goes, as they print it, to a file the mod
	// reads while the commit runs. It is removed when the commit is done.
	var out io.Writer = io.Discard
	if p.Token != "" {
		path, err := guiFile(d, "commit", p.Token)
		if err != nil {
			return nil, err
		}
		file, err := os.OpenFile(path+".log", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return nil, err
		}
		defer os.Remove(path + ".log")
		defer file.Close()
		out = file
	}
	done, err := d.Repo.CommitStaged(ctx, p.Message, p.Confirmed, out)
	var exit *git.ExitError
	if errors.As(err, &exit) && strings.TrimSpace(exit.Stderr) != "" {
		// A refused commit leaves the index as it was: what is staged now is
		// what the commit was asked to record.
		var staged []string
		if changes, listErr := d.Repo.Changes(ctx, git.Scope{Kind: git.Uncommitted}); listErr == nil {
			seen := map[string]bool{}
			for _, change := range changes {
				if change.Staged && !seen[change.Path] {
					seen[change.Path] = true
					staged = append(staged, change.Path)
				}
			}
		}
		return nil, refusedCommit{err: err, fix: review.HookPayload(exit.Code, exit.Stderr, staged)}
	}
	if err != nil {
		return nil, err
	}
	return CommittedJSON(done), nil
}

// refusedCommit is a commit git or your hooks refused, with the text that
// would hand what they printed to an agent.
type refusedCommit struct {
	err error
	fix string
}

func (e refusedCommit) Error() string { return e.err.Error() }
func (e refusedCommit) Unwrap() error { return e.err }
