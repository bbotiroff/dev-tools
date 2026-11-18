package harness

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// ErrTooLong means the program answered with more than anyone would read as
// a commit message.
var ErrTooLong = errors.New("the answer is too long to be a commit message")

const (
	// maxAnswer is how much of the program's answer is read.
	maxAnswer = 64 << 10
	// maxErrors is how much of what it prints on stderr is kept, to say why
	// it failed.
	maxErrors = 16 << 10
	// stopGrace is how long the program has to end after it is told to,
	// before it is killed, and how long its output may stay open after it
	// has ended.
	stopGrace = 2 * time.Second
	// answerFile is where codex writes its last message, in the working folder.
	answerFile = "answer.txt"
)

// args are the fixed arguments of each program. Neither gets a tool that
// could change a file:
//
//   - claude prints its answer and ends (-p), with no tools at all, no MCP
//     server, no skill or slash command, no saved session, and none of your
//     settings files, so that none of your hooks or plugins runs.
//   - codex runs in its read-only sandbox, saves no session, reads neither
//     your config.toml nor your rules, and writes its last message to a file
//     in the working folder.
//
// Both read the request from their standard input.
func (p Program) args(dir string) []string {
	switch p.Name {
	case "claude":
		return []string{"-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
			"--no-session-persistence", "--setting-sources", ""}
	case "codex":
		return []string{"exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
			"--ignore-rules", "--color", "never", "-o", filepath.Join(dir, answerFile), "-"}
	}
	return nil
}

// Write runs the program in dir, an empty folder, with request on its
// standard input, and returns its answer as it gave it. It runs in a process
// group of its own; when ctx is done the group is told to end, and killed if
// it has not after a moment. Whatever the program left running when it
// ended is killed too.
func (p Program) Write(ctx context.Context, dir, request string) (string, error) {
	args := p.args(dir)
	if args == nil || p.Path == "" {
		return "", fmt.Errorf("%q is not a program the plugin runs", p.Name)
	}
	stdout := &capped{limit: maxAnswer}
	stderr := &capped{limit: maxErrors}
	cmd := exec.Command(p.Path, args...)
	cmd.Dir = dir
	cmd.Env = environment()
	cmd.Stdin = strings.NewReader(request)
	cmd.Stdout, cmd.Stderr = stdout, stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = stopGrace // a child that holds the output open does not hold up Wait
	if err := cmd.Start(); err != nil {
		return "", err
	}
	group := cmd.Process.Pid
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	var err error
	select {
	case err = <-done:
	case <-ctx.Done():
		syscall.Kill(-group, syscall.SIGTERM)
		select {
		case <-done:
		case <-time.After(stopGrace):
			syscall.Kill(-group, syscall.SIGKILL)
			<-done
		}
		err = ctx.Err()
	}
	syscall.Kill(-group, syscall.SIGKILL) // whatever it left behind

	var exit *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case errors.As(err, &exit):
		if line := errorLine(stderr.String()); line != "" {
			return "", fmt.Errorf("%s: %s", p.Name, line)
		}
		return "", fmt.Errorf("%s stopped with exit status %d", p.Name, exit.ExitCode())
	case err != nil && !errors.Is(err, exec.ErrWaitDelay):
		return "", err
	}

	if p.Name == "codex" {
		return readAnswer(filepath.Join(dir, answerFile))
	}
	if stdout.over {
		return "", ErrTooLong
	}
	return stdout.String(), nil
}

// readAnswer reads the file codex wrote its answer to.
func readAnswer(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("codex wrote no answer: %w", err)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxAnswer+1))
	if err != nil {
		return "", err
	}
	if len(data) > maxAnswer {
		return "", ErrTooLong
	}
	return string(data), nil
}

// environment is yours, without what would tell the program it runs inside
// Herdr, inside a git command, or inside Claude Code.
func environment() []string {
	var env []string
	for _, kv := range os.Environ() {
		name, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(name, "HERDR_") || strings.HasPrefix(name, "GIT_") || name == "CLAUDECODE" {
			continue
		}
		env = append(env, kv)
	}
	return env
}

// errorLine picks what to show of a failed program's stderr: its last line
// that begins with "error", or else its last line.
func errorLine(stderr string) string {
	var last, lastError string
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		last = line
		if strings.HasPrefix(strings.ToLower(line), "error") {
			lastError = line
		}
	}
	if lastError != "" {
		last = lastError
	}
	return tty.Truncate(last, 300)
}

// capped keeps the first limit bytes written to it and notes whether there
// were more.
type capped struct {
	limit int
	buf   []byte
	over  bool
}

// Write takes everything, so that the program is never stopped by a full
// pipe, and keeps what fits.
func (c *capped) Write(b []byte) (int, error) {
	n := len(b)
	if room := c.limit - len(c.buf); n > room {
		c.over = true
		b = b[:room]
	}
	c.buf = append(c.buf, b...)
	return n, nil
}

func (c *capped) String() string { return string(c.buf) }
