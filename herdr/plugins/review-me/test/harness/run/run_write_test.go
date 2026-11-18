package run_test

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/harness/harnesstest"
)

const request = "Write a git commit message for the staged changes below.\n\ndiff --git a/x b/x\n+new line\n"

// standIn puts a program called name in its own folder, and returns it with
// an empty working folder and the path its Recorder writes down to.
func standIn(t *testing.T, name, body string) (p harness.Program, workDir, log string) {
	t.Helper()
	bin, logs := t.TempDir(), t.TempDir()
	log = filepath.Join(logs, "seen")
	body = strings.ReplaceAll(body, "$LOG", log)
	p = harness.Program{Name: name, Path: harnesstest.StandIn(t, bin, name, body)}
	workDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return p, workDir, log
}

func TestProgram_Write_GivesClaudeTheRequestOnStdinAndNoTools(t *testing.T) {
	p, dir, log := standIn(t, "claude", harnesstest.Recorder("$LOG", "printf 'Add the harness\\n'"))

	answer, err := p.Write(context.Background(), dir, request)

	if err != nil {
		t.Fatal(err)
	}
	if answer != "Add the harness\n" {
		t.Errorf("answer = %q", answer)
	}
	want := []string{"-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
		"--no-session-persistence", "--setting-sources", ""}
	if got := harnesstest.Args(t, log); !slices.Equal(got, want) {
		t.Errorf("arguments:\n got %q\nwant %q", got, want)
	}
	if got := harnesstest.Read(t, log+".stdin"); got != request {
		t.Errorf("stdin = %q, want the request", got)
	}
}

// codex prints its progress on stdout and writes its last message to the
// file named by -o. Only that file is the answer.
func TestProgram_Write_RunsCodexReadOnlyAndReadsItsAnswerFile(t *testing.T) {
	answerFile := `out=""; prev=""; for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done; ` +
		`echo "thinking..."; printf 'Add the harness\n' > "$out"`
	p, dir, log := standIn(t, "codex", harnesstest.Recorder("$LOG", answerFile))

	answer, err := p.Write(context.Background(), dir, request)

	if err != nil {
		t.Fatal(err)
	}
	if answer != "Add the harness\n" {
		t.Errorf("answer = %q, want the -o file's content", answer)
	}
	want := []string{"exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
		"--ignore-rules", "--color", "never", "-o", filepath.Join(dir, "answer.txt"), "-"}
	if got := harnesstest.Args(t, log); !slices.Equal(got, want) {
		t.Errorf("arguments:\n got %q\nwant %q", got, want)
	}
	if got := harnesstest.Read(t, log+".stdin"); got != request {
		t.Errorf("stdin = %q, want the request", got)
	}
}

func TestProgram_Write_StartsInTheGivenFolder(t *testing.T) {
	p, dir, log := standIn(t, "claude", harnesstest.Recorder("$LOG", "echo ok"))

	if _, err := p.Write(context.Background(), dir, request); err != nil {
		t.Fatal(err)
	}

	if got := strings.TrimSpace(harnesstest.Read(t, log+".cwd")); got != dir {
		t.Errorf("started in %s, want %s", got, dir)
	}
}

// The program is not Herdr's, nor a git hook: what tells a program it runs
// inside Herdr, inside a git command or inside Claude Code is not passed on.
func TestProgram_Write_KeepsHerdrGitAndClaudeCodeVariablesFromTheProgram(t *testing.T) {
	for _, name := range []string{"HERDR_PANE_ID", "HERDR_SOCKET_PATH", "GIT_DIR", "GIT_INDEX_FILE", "CLAUDECODE"} {
		t.Setenv(name, "set")
	}
	t.Setenv("KEEP_ME", "kept")
	p, dir, log := standIn(t, "claude", harnesstest.Recorder("$LOG", "echo ok"))

	if _, err := p.Write(context.Background(), dir, request); err != nil {
		t.Fatal(err)
	}

	env := "\n" + harnesstest.Read(t, log+".env")
	for _, name := range []string{"HERDR_PANE_ID", "HERDR_SOCKET_PATH", "GIT_DIR", "GIT_INDEX_FILE", "CLAUDECODE"} {
		if strings.Contains(env, "\n"+name+"=") {
			t.Errorf("the program was given %s", name)
		}
	}
	for _, name := range []string{"KEEP_ME", "HOME", "PATH"} {
		if !strings.Contains(env, "\n"+name+"=") {
			t.Errorf("the program was not given %s", name)
		}
	}
}

func TestProgram_Write_RefusesAnAnswerOver64KiB(t *testing.T) {
	p, dir, _ := standIn(t, "claude", `cat > /dev/null; i=0; while [ $i -lt 1100 ]; do printf '%064d\n' 0; i=$((i+1)); done`)

	_, err := p.Write(context.Background(), dir, request)

	if !errors.Is(err, harness.ErrTooLong) {
		t.Errorf("err = %v, want ErrTooLong", err)
	}
}

// alive reports whether a process is still running. A process that has
// ended but not been reaped yet counts as ended.
func alive(pid string) bool {
	out, err := exec.Command("ps", "-p", pid, "-o", "stat=").Output()
	state := strings.TrimSpace(string(out))
	return err == nil && state != "" && !strings.HasPrefix(state, "Z")
}

func waitGone(t *testing.T, pid string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for alive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("process %s, started by the program, is still running", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// What the program started goes with it: an agent program may run others.
func TestProgram_Write_StopsTheProgramAndWhatItStartedWhenCancelled(t *testing.T) {
	p, dir, log := standIn(t, "claude", `cat > /dev/null; sleep 30 & echo $! > '$LOG.child'; sleep 30`)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := p.Write(ctx, dir, request)
		done <- err
	}()
	child := strings.TrimSpace(harnesstest.WaitFor(t, log+".child"))

	cancel()

	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("err = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Write did not return after it was cancelled")
	}
	waitGone(t, child)
}

// Everything the program started is asked to end before anything is
// killed, so that it can tidy up as when you press Ctrl+C.
func TestProgram_Write_AsksWhatTheProgramStartedToEndFirst(t *testing.T) {
	p, dir, log := standIn(t, "claude", `cat > /dev/null; `+
		`sh -c "trap 'echo asked > \"$LOG.asked\"; exit 0' TERM; echo \$\$ > \"$LOG.child\"; while :; do sleep 0.05; done" & `+
		`wait`)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := p.Write(ctx, dir, request)
		done <- err
	}()
	harnesstest.WaitFor(t, log+".child")

	cancel()
	<-done

	if got := strings.TrimSpace(harnesstest.WaitFor(t, log+".asked")); got != "asked" {
		t.Errorf("the program's child was not asked to end: %q", got)
	}
}

func TestProgram_Write_StopsAtTheDeadline(t *testing.T) {
	p, dir, log := standIn(t, "codex", `cat > /dev/null; sleep 30 & echo $! > '$LOG.child'; sleep 30`)
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()

	start := time.Now()
	_, err := p.Write(ctx, dir, request)

	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v, want context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > 4*time.Second {
		t.Errorf("Write took %v after a deadline of 500ms", elapsed)
	}
	waitGone(t, strings.TrimSpace(harnesstest.Read(t, log+".child")))
}

// A program that answers and leaves something running behind it, holding
// its output open, does not keep the pane waiting, and what it left is stopped.
func TestProgram_Write_ReturnsWhenTheProgramExitsLeavingAChildBehind(t *testing.T) {
	p, dir, log := standIn(t, "claude", `cat > /dev/null; sleep 30 & echo $! > '$LOG.child'; echo 'Add the harness'`)

	start := time.Now()
	answer, err := p.Write(context.Background(), dir, request)

	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("Write took %v", elapsed)
	}
	if err != nil || strings.TrimSpace(answer) != "Add the harness" {
		t.Errorf("answer %q, err %v", answer, err)
	}
	waitGone(t, strings.TrimSpace(harnesstest.Read(t, log+".child")))
}

// codex logs with timestamps and says what went wrong on a line that begins
// with "ERROR:". That line is what the reviewer needs to see.
func TestProgram_Write_ReportsTheProgramsLastErrorLine(t *testing.T) {
	for _, tc := range []struct {
		name, script, want string
	}{
		{"the last error line among log lines",
			`echo 'ERROR: stream disconnected, retrying' >&2; ` +
				`echo '2026-11-16T02:44:40Z ERROR codex_login: refresh failed' >&2; ` +
				`echo 'ERROR: Your access token could not be refreshed. Please log out and sign in again.' >&2; ` +
				`echo '2026-11-16T02:44:41Z ERROR codex_login: refresh failed' >&2; exit 1`,
			"codex: ERROR: Your access token could not be refreshed. Please log out and sign in again."},
		{"no error line: the last line",
			`echo 'Checking your login' >&2; echo 'Not logged in. Run codex login.' >&2; echo >&2; exit 1`,
			"codex: Not logged in. Run codex login."},
		{"nothing printed", `exit 3`, "codex stopped with exit status 3"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, dir, _ := standIn(t, "codex", "cat > /dev/null; "+tc.script)

			_, err := p.Write(context.Background(), dir, request)

			if err == nil || err.Error() != tc.want {
				t.Errorf("err = %v, want %q", err, tc.want)
			}
		})
	}
}
