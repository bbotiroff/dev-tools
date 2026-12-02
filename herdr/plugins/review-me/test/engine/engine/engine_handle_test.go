package engine_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/engine"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/app/apptest"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

var uncommitted = obj{"kind": "uncommitted"}

func TestHandle_ChangesListsStagedAndUnstagedFilesWithTheStagedPrint(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("edited.txt", "changed\n")
	r.Write("fresh.txt", "new\n")
	gittest.Stage(t, repo, "edited.txt")

	out := roundTrip(t, handle(t, deps(t, repo), "changes", obj{"scope": uncommitted}))

	got := []string{}
	for _, c := range out["changes"].([]any) {
		change := c.(map[string]any)
		got = append(got, change["status"].(string)+" "+change["path"].(string)+map[bool]string{true: " staged", false: ""}[change["staged"] == true])
	}
	want := "M edited.txt staged | ? fresh.txt"
	if strings.Join(got, " | ") != want {
		t.Errorf("changes = %q, want %q", strings.Join(got, " | "), want)
	}
	print, err := repo.StagedPrint(gittest.Ctx)
	if err != nil || out["staged_print"] != print {
		t.Errorf("staged_print = %v, want %q (%v)", out["staged_print"], print, err)
	}
}

func TestHandle_TheBranchScopeWithoutABaseUsesTheDefaultAndSaysWhich(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Git("switch", "-q", "-c", "feature")
	r.Write("b.txt", "two\n")
	r.Commit("second")

	out := roundTrip(t, handle(t, deps(t, r.Open()), "changes", obj{"scope": obj{"kind": "branch"}}))

	if out["base"] != "main" {
		t.Errorf("base = %v, want main", out["base"])
	}
	changes := out["changes"].([]any)
	if len(changes) != 1 || changes[0].(map[string]any)["path"] != "b.txt" {
		t.Errorf("changes = %v, want only b.txt", changes)
	}
}

func TestHandle_TheBranchScopeWithoutABaseInAStackComparesWithTheBranchBelow(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Git("switch", "-q", "-c", "lower")
	r.Write("lower.txt", "lower\n")
	r.Commit("lower")
	r.Git("switch", "-q", "-c", "upper")
	r.Write("upper.txt", "upper\n")
	r.Commit("upper")
	gittest.WriteStack(r, []string{"main", "lower", "upper"})

	out := roundTrip(t, handle(t, deps(t, r.Open()), "changes", obj{"scope": obj{"kind": "branch"}}))
	if out["base"] != "lower" {
		t.Errorf("base = %v, want lower", out["base"])
	}
	changes := out["changes"].([]any)
	if len(changes) != 1 || changes[0].(map[string]any)["path"] != "upper.txt" {
		t.Errorf("changes = %v, want only upper.txt", changes)
	}

	// A base_branch in the settings is still what the person asked for.
	d := deps(t, r.Open())
	d.Config.BaseBranch = "main"
	if out := roundTrip(t, handle(t, d, "changes", obj{"scope": obj{"kind": "branch"}})); out["base"] != "main" {
		t.Errorf("with base_branch main: base = %v, want main", out["base"])
	}
}

func TestHandle_TheLastTurnBeforeAnyTurnIsNoTurn(t *testing.T) {
	_, repo := gittest.Stageable(t)

	_, err := engine.Handle(gittest.Ctx, "changes", encode(t, obj{"scope": obj{"kind": "last-turn"}}), deps(t, repo))

	if !errors.Is(err, git.ErrNoTurn) {
		t.Fatalf("err = %v, want no turn", err)
	}
	if kind := answerOf(t, nil, err)["kind"]; kind != "no_turn" {
		t.Errorf("kind = %v, want no_turn", kind)
	}
}

func TestHandle_StartTurnRecordsTheTreeTheLastTurnComparesWith(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("a.txt", "before the turn\n")
	d := deps(t, repo)

	turn := roundTrip(t, handle(t, d, "start-turn", obj{"pane": "t3"}))
	r.Write("a.txt", "during the turn\n")
	r.Write("made.txt", "by the agent\n")
	out := roundTrip(t, handle(t, d, "changes", obj{"scope": obj{"kind": "last-turn"}}))

	if turn["pane_id"] != "t3" {
		t.Errorf("turn = %v, want pane t3", turn)
	}
	var paths []string
	for _, c := range out["changes"].([]any) {
		paths = append(paths, c.(map[string]any)["path"].(string))
	}
	if strings.Join(paths, " ") != "a.txt made.txt" {
		t.Errorf("last turn lists %v, want a.txt made.txt", paths)
	}
	if out["turn"].(map[string]any)["pane_id"] != "t3" {
		t.Errorf("the listing names turn %v", out["turn"])
	}
}

func TestHandle_StartTurnNeedsThePane(t *testing.T) {
	_, repo := gittest.Stageable(t)
	_, err := engine.Handle(gittest.Ctx, "start-turn", encode(t, obj{}), deps(t, repo))
	var bad engine.BadRequest
	if !errors.As(err, &bad) {
		t.Errorf("err = %v, want a bad request", err)
	}
}

func TestHandle_DiffShowsTheWholeFileWithColoursAndTheWordsThatChanged(t *testing.T) {
	r := gittest.NewTestRepo(t)
	lines := []string{"package main", "", "// é: a comment", "func a() {}", "func b() {}", "func c() {}"}
	r.Write("x.go", strings.Join(lines, "\n")+"\n")
	r.Commit("first")
	lines[3] = "func aé() {}"
	r.Write("x.go", strings.Join(lines, "\n")+"\n")

	out := roundTrip(t, handle(t, deps(t, r.Open()), "diff", obj{"scope": uncommitted, "change": obj{"status": "M", "path": "x.go"}}))

	hunks := out["hunks"].([]any)
	if len(hunks) != 1 {
		t.Fatalf("hunks = %d, want the whole file as one", len(hunks))
	}
	hunk := hunks[0].(map[string]any)
	got := hunk["lines"].([]any)
	if len(got) != 7 { // six lines, one of them both removed and added
		t.Fatalf("lines = %d, want 7: %v", len(got), got)
	}
	removed, added := got[3].(map[string]any), got[4].(map[string]any)
	if removed["k"] != 2.0 || added["k"] != 1.0 || added["t"] != "func aé() {}" {
		t.Fatalf("lines 4 and 5 are %v and %v", removed, added)
	}
	// The changed word, in UTF-16 units: "aé" starts at 5 and "é" is one unit.
	if words := added["iw"].([]any); len(words) != 1 || words[0].([]any)[0] != 5.0 || words[0].([]any)[1] != 7.0 {
		t.Errorf("changed words = %v, want [[5 7]]", added["iw"])
	}
	// The colour runs cover the line exactly, in UTF-16 units.
	for _, at := range []int{0, 2, 4} {
		line := got[at].(map[string]any)
		total := 0.0
		for _, run := range line["hl"].([]any) {
			total += run.([]any)[0].(float64)
		}
		if want := float64(len([]rune(line["t"].(string)))); total != want {
			t.Errorf("line %d: colour runs cover %v units, want %v", at, total, want)
		}
	}
	comment := got[2].(map[string]any)["hl"].([]any)[0].([]any)
	if comment[1] != "#737aa2" || comment[2] != true {
		t.Errorf("the comment is coloured %v, want #737aa2 italic", comment)
	}
	if out["one_sided"] != false {
		t.Error("a modified file is one-sided")
	}
	if pairs := hunk["pairs"].([]any); len(pairs) != 6 {
		t.Errorf("pairs = %v, want six rows side by side", pairs)
	}
}

func TestHandle_DiffOfANewFileIsOneSided(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("fresh.txt", "one\ntwo\n")

	out := roundTrip(t, handle(t, deps(t, repo), "diff", obj{"scope": uncommitted, "change": obj{"status": "?", "path": "fresh.txt"}}))

	if out["one_sided"] != true {
		t.Errorf("one_sided = %v, want true", out["one_sided"])
	}
}

func TestHandle_DiffOfTheBranchScopeNeedsTheBaseTheListWasMadeWith(t *testing.T) {
	_, repo := gittest.Stageable(t)
	_, err := engine.Handle(gittest.Ctx, "diff", encode(t, obj{"scope": obj{"kind": "branch"}, "change": obj{"status": "M", "path": "a.txt"}}), deps(t, repo))
	var bad engine.BadRequest
	if !errors.As(err, &bad) {
		t.Errorf("err = %v, want a bad request", err)
	}
}

func TestHandle_StageAndUnstageNeedAHandleAllowedToStage(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "one\n")
	r.Commit("first")
	r.Write("a.txt", "two\n")
	unattended := r.OpenUnattended()
	before := r.State()

	if _, err := engine.Handle(gittest.Ctx, "stage", encode(t, obj{"paths": []string{"a.txt"}}), deps(t, unattended)); err == nil {
		t.Error("a handle that was not allowed to stage staged")
	}
	r.AssertUntouched(before)

	allowed := r.Open()
	if refused := handle(t, deps(t, allowed), "stage", obj{"paths": []string{"a.txt"}}); len(refused.([]engine.RefusalJSON)) != 0 {
		t.Fatalf("refused = %v", refused)
	}
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "a.txt" {
		t.Errorf("staged = %q, want a.txt", staged)
	}
	handle(t, deps(t, allowed), "unstage", obj{"paths": []string{"a.txt"}})
	if staged := r.Git("diff", "--cached", "--name-only"); staged != "" {
		t.Errorf("still staged: %q", staged)
	}
}

func TestHandle_StageNeedsTheFiles(t *testing.T) {
	_, repo := gittest.Stageable(t)
	if _, err := engine.Handle(gittest.Ctx, "stage", encode(t, obj{}), deps(t, repo)); err == nil {
		t.Error("stage with no files was answered")
	}
}

func TestHandle_CommitNeedsAHandleAllowedToCommitAndTheConfirmedPrint(t *testing.T) {
	r, repo := gittest.Stageable(t) // allowed to stage, not to commit
	r.Write("a.txt", "changed\n")
	gittest.Stage(t, repo, "a.txt")
	print, _ := repo.StagedPrint(gittest.Ctx)
	d := deps(t, repo)

	if _, err := engine.Handle(gittest.Ctx, "commit", encode(t, obj{"message": "x", "confirmed": print}), d); err == nil {
		t.Error("a handle that was not allowed to commit committed")
	}
	repo.AllowCommitting()
	_, err := engine.Handle(gittest.Ctx, "commit", encode(t, obj{"message": "x"}), d)
	var bad engine.BadRequest
	if !errors.As(err, &bad) {
		t.Errorf("a commit without the confirmed print: err = %v, want a bad request", err)
	}
	if count := r.Git("rev-list", "--count", "HEAD"); count != "1" {
		t.Errorf("commits = %s, want the first only", count)
	}
}

func TestHandle_CommitRecordsWhatIsStagedAndRemovesItsOutputFile(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("a.txt", "changed\n")
	gittest.Stage(t, repo, "a.txt")
	print, _ := repo.StagedPrint(gittest.Ctx)
	d := deps(t, repo)

	out := roundTrip(t, handle(t, d, "commit", obj{"message": "change a\n\nwhy", "confirmed": print, "token": "abcd1234"}))

	if out["subject"] != "change a" || r.Git("log", "-1", "--format=%H") != out["hash"] {
		t.Errorf("committed = %v", out)
	}
	if _, err := os.Stat(filepath.Join(d.DataRoot, "gui", "commit-abcd1234.log")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the output file is still there: %v", err)
	}
}

func TestHandle_CommitIsHeldToWhatWasConfirmed(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("a.txt", "changed\n")
	gittest.Stage(t, repo, "a.txt")
	print, _ := repo.StagedPrint(gittest.Ctx)
	r.Write("a.txt", "changed again\n")
	gittest.Stage(t, repo, "a.txt")

	if _, err := engine.Handle(gittest.Ctx, "commit", encode(t, obj{"message": "x", "confirmed": print}), deps(t, repo)); err == nil {
		t.Error("committed although what is staged changed after it was confirmed")
	}
	if count := r.Git("rev-list", "--count", "HEAD"); count != "1" {
		t.Errorf("commits = %s, want the first only", count)
	}
}

func TestHandle_CommentsAreKeptInTheCheckoutsDataFolder(t *testing.T) {
	_, repo := gittest.Stageable(t)
	d := deps(t, repo)
	comment := obj{"path": "a.txt", "side": "new", "start": 1, "end": 2, "snippet": []string{"+one", "+two"}, "text": "why?"}

	first := roundTrip(t, handle(t, d, "comment-add", obj{"comment": comment}))
	comment["text"] = "and this"
	second := roundTrip(t, handle(t, d, "comment-add", obj{"comment": comment}))
	handle(t, d, "comment-update", obj{"id": first["id"], "text": "why, really?"})
	handle(t, d, "comments-mark-sent", obj{"ids": []any{second["id"]}})

	all := encode(t, handle(t, d, "comments", nil))
	if !strings.Contains(string(all), `"text":"why, really?"`) || !strings.Contains(string(all), `"sent":true`) {
		t.Errorf("comments = %s", all)
	}
	if _, err := os.Stat(filepath.Join(repo.DataDir(), "comments.json")); err != nil {
		t.Errorf("comments.json: %v", err)
	}
	payload := handle(t, d, "payload", obj{"ids": []any{first["id"]}}).(string)
	if !strings.HasPrefix(payload, "Review comments (1)\n\n1. a.txt, lines 1-2\n> +one\n> +two\nwhy, really?") {
		t.Errorf("payload = %q", payload)
	}
	handle(t, d, "comments-clear-sent", nil)
	handle(t, d, "comment-delete", obj{"id": first["id"]})
	if all := encode(t, handle(t, d, "comments", nil)); string(all) != "[]" {
		t.Errorf("after clearing and deleting: %s", all)
	}
}

func TestHandle_APayloadIsCleanedOfControlCharacters(t *testing.T) {
	_, repo := gittest.Stageable(t)
	d := deps(t, repo)
	added := roundTrip(t, handle(t, d, "comment-add", obj{"comment": obj{"path": "a.txt", "side": "new", "start": 1, "end": 1, "snippet": []string{"+x\x1b[201~"}, "text": "end\x1b[201~paste"}}))

	payload := handle(t, d, "payload", obj{"ids": []any{added["id"]}}).(string)

	if strings.ContainsRune(payload, 0x1b) {
		t.Errorf("payload keeps an escape: %q", payload)
	}
}

func TestHandle_ACommentNeedsAFileLinesAndASide(t *testing.T) {
	_, repo := gittest.Stageable(t)
	for _, comment := range []obj{
		{"side": "new", "start": 1, "end": 1},
		{"path": "a", "side": "new", "start": 0, "end": 1},
		{"path": "a", "side": "new", "start": 3, "end": 2},
		{"path": "a", "side": "left", "start": 1, "end": 1},
	} {
		if _, err := engine.Handle(gittest.Ctx, "comment-add", encode(t, obj{"comment": comment}), deps(t, repo)); err == nil {
			t.Errorf("comment %v was saved", comment)
		}
	}
}

func TestHandle_TheProgramIsGivenExactlyThePreparedRequest(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("a.txt", "staged change\n")
	gittest.Stage(t, repo, "a.txt")
	writer := &apptest.Writer{Answer: "Change a\n"}
	d := deps(t, repo)
	d.Write = writer.Write

	programs := roundTrip(t, handle(t, d, "programs", nil))
	prepared := roundTrip(t, handle(t, d, "prepare", obj{"token": "tok12345"}))
	r.Write("a.txt", "staged later\n")
	gittest.Stage(t, repo, "a.txt")
	message := handle(t, d, "suggest", obj{"token": "tok12345", "name": "codex"})

	if len(programs["programs"].([]any)) != 2 || programs["chosen"] != nil {
		t.Errorf("programs = %v", programs)
	}
	if prepared["lines"].(float64) < 5 {
		t.Errorf("prepared = %v", prepared)
	}
	if message != "Change a" || len(writer.Calls) != 1 {
		t.Fatalf("message = %q, calls = %d", message, len(writer.Calls))
	}
	request := writer.Calls[0].Request
	if !strings.Contains(request, "+staged change") || strings.Contains(request, "staged later") || writer.Calls[0].Program.Name != "codex" {
		t.Errorf("the program was given %q", request)
	}
	if _, err := os.Stat(filepath.Join(d.DataRoot, "gui", "request-tok12345.json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the prepared request is still on disk: %v", err)
	}
	if _, err := engine.Handle(gittest.Ctx, "suggest", encode(t, obj{"token": "tok12345", "name": "codex"}), d); err == nil {
		t.Error("a request was suggested twice")
	}
}

func TestHandle_SuggestRunsOnlyAProgramThePluginRuns(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("a.txt", "staged change\n")
	gittest.Stage(t, repo, "a.txt")
	writer := &apptest.Writer{Answer: "x"}
	d := deps(t, repo)
	d.Write = writer.Write
	handle(t, d, "prepare", obj{"token": "tok12345"})

	if _, err := engine.Handle(gittest.Ctx, "suggest", encode(t, obj{"token": "tok12345", "name": "bash"}), d); err == nil {
		t.Error("bash was run")
	}
	if len(writer.Calls) != 0 {
		t.Errorf("calls = %d", len(writer.Calls))
	}
}

func TestHandle_TokensCannotNameAFileOutsideTheGuiFolder(t *testing.T) {
	_, repo := gittest.Stageable(t)
	for _, token := range []string{"../../x1234567", "ABCDEFGH", "short", strings.Repeat("a", 41), ""} {
		if _, err := engine.Handle(gittest.Ctx, "prepare", encode(t, obj{"token": token}), deps(t, repo)); err == nil {
			t.Errorf("token %q was accepted", token)
		}
	}
}

func TestHandle_ChooseKeepsThePick(t *testing.T) {
	_, repo := gittest.Stageable(t)
	d := deps(t, repo)
	handle(t, d, "choose", obj{"name": "codex"})
	if chosen := roundTrip(t, handle(t, d, "programs", nil))["chosen"]; chosen != "codex" {
		t.Errorf("chosen = %v", chosen)
	}
	if _, err := engine.Handle(gittest.Ctx, "choose", encode(t, obj{"name": "sh"}), d); err == nil {
		t.Error("sh was chosen")
	}
}

func TestHandle_UnknownRequestsAndBadJSONAreBadRequests(t *testing.T) {
	_, repo := gittest.Stageable(t)
	for _, call := range []struct{ request, params string }{{"push", "{}"}, {"changes", "{"}, {"changes", `{"scope":{"kind":"everything"}}`}} {
		_, err := engine.Handle(gittest.Ctx, call.request, []byte(call.params), deps(t, repo))
		var bad engine.BadRequest
		if !errors.As(err, &bad) {
			t.Errorf("%s %s: err = %v, want a bad request", call.request, call.params, err)
		}
	}
}

func TestHandle_DiscardRemovesThePreparedRequest(t *testing.T) {
	r, repo := gittest.Stageable(t)
	r.Write("a.txt", "staged change\n")
	gittest.Stage(t, repo, "a.txt")
	d := deps(t, repo)
	handle(t, d, "prepare", obj{"token": "tok12345"})

	handle(t, d, "discard", obj{"token": "tok12345"})

	if _, err := os.Stat(filepath.Join(d.DataRoot, "gui", "request-tok12345.json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the request is still on disk: %v", err)
	}
	handle(t, d, "discard", obj{"token": "tok12345"}) // nothing left to discard is not an error
	if _, err := engine.Handle(gittest.Ctx, "suggest", encode(t, obj{"token": "tok12345", "name": "codex"}), d); err == nil {
		t.Error("a discarded request was suggested")
	}
}

// A commit your hooks refuse answers with what they printed, and with the
// text the app pastes into the agent's input if you send it.
func TestHandle_ARefusedCommitAnswersWithTheTextForTheAgent(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("a.txt", "changed\n")
	gittest.Stage(t, repo, "a.txt")
	print, _ := repo.StagedPrint(gittest.Ctx)
	gittest.WriteScript(t, filepath.Join(r.Dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'lint: a.txt:1 trailing space'\nexit 1\n")

	_, err := engine.Handle(gittest.Ctx, "commit", encode(t, obj{"message": "x", "confirmed": print}), deps(t, repo))
	out := answerOf(t, nil, err)

	if out["kind"] != "exit" || out["stderr"] != "lint: a.txt:1 trailing space\n" {
		t.Errorf("answer = %v", out)
	}
	fix, _ := out["fix"].(string)
	for _, want := range []string{"git commit exited 1", "Staged files (1):\n- a.txt", "lint: a.txt:1 trailing space", "Don't stage or commit"} {
		if !strings.Contains(fix, want) {
			t.Errorf("fix does not hold %q:\n%s", want, fix)
		}
	}
}

func TestHandle_OnlyARefusedCommitCarriesTheTextForTheAgent(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("a.txt", "changed\n")
	gittest.Stage(t, repo, "a.txt")
	print, _ := repo.StagedPrint(gittest.Ctx)
	r.Write("a.txt", "changed again\n")
	gittest.Stage(t, repo, "a.txt")

	_, err := engine.Handle(gittest.Ctx, "commit", encode(t, obj{"message": "x", "confirmed": print}), deps(t, repo))
	if out := answerOf(t, nil, err); out["fix"] != nil {
		t.Errorf("a commit refused before git ran carries fix: %v", out)
	}
}
