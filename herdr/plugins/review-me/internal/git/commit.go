package git

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Committing is the second thing the plugin can write in a repository, after
// staging, and it happens only when the reviewer has read the message,
// confirmed it, and pressed y. It is the one git command run as when you run
// it yourself: your hooks run, and if your configuration signs commits, git
// signs this one. Nothing else the plugin runs has hooks on.

// CommitCommand is the one command the committing mode runs. The message
// arrives on standard input; what is committed is what is staged, nothing
// more and nothing less.
var CommitCommand = []string{"commit", "--cleanup=whitespace", "-F", "-"}

// IsCommitProcess reports whether a command line, as a list of running
// processes shows it, is the commit CommitCommand makes: git, with whatever
// options go before the subcommand, ending in exactly that command.
func IsCommitProcess(words []string) bool {
	n := len(CommitCommand)
	return len(words) > n && filepath.Base(words[0]) == "git" && slices.Equal(words[len(words)-n:], CommitCommand)
}

// commitHardening replaces the usual options for the commit. Hooks, filters
// and the rest are as you have them, since a commit with your hooks skipped
// would skip your checks. What stays off: a pager, and git's housekeeping,
// which would start a program that outlives the commit.
var commitHardening = []string{"--no-pager", "-c", "gc.auto=0", "-c", "maintenance.auto=false"}

// hooksQuery asks git where hooks are, with your core.hooksPath. It is run
// without the option that points hooks at /dev/null, which would otherwise be
// the answer. rev-parse runs no hook.
var hooksQuery = []string{"rev-parse", "--git-path", "hooks"}

// CommitTimeout is how long a commit may take, hooks included. A variable
// so that tests can shorten it.
var CommitTimeout = 5 * time.Minute

// ErrStagedChanged means what is staged is no longer what was confirmed.
var ErrStagedChanged = errors.New("what is staged changed after you confirmed it, so nothing was committed")

// CommitHookNames are the hooks git runs for a commit made with -F: the
// commit's own, and the ones it runs on the index and the refs it writes.
var CommitHookNames = []string{"pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction"}

// commitConfigQuery is the second allowed use of `git config`: reading
// whether commits are signed, and with which program, and whether a
// file-system monitor is set, so that the question can name them.
var commitConfigQuery = []string{"config", "--null", "--get-regexp", `^(commit\.gpgsign|gpg\.format|gpg\.program|gpg\.[a-z0-9]+\.program|core\.fsmonitor)$`}

// hookConfigs are files that hook frameworks read to decide what to run.
var hookConfigs = []string{".pre-commit-config.yaml", "lefthook.yml", "lefthook.yaml", ".lefthook.yml", ".lefthook.yaml"}

// Committed is what a commit made.
type Committed struct {
	Hash, Subject string
	// Differs lists the files whose committed version is not the one that
	// was staged when the commit was confirmed: a hook or another program
	// changed them while git ran.
	Differs []string
	// Warning says what went wrong after the commit was made.
	Warning string
}

// Hook is a hook a commit would run.
type Hook struct{ Name, Path string }

// HookReport lists the hooks a commit would run, and the files that can
// decide what they do and have changes that are not committed.
type HookReport struct {
	Hooks    []Hook
	Changed  []string // hook files with changes that are not committed
	Touched  []string // hook files changed since the agent's last turn began
	Programs []string // other programs the commit runs, such as a signing program
}

// AllowCommitting lets this handle make commits through CommitStaged. Only the
// pane calls it. Being allowed to stage does not allow committing.
func (r *Repo) AllowCommitting() { r.canCommit = true }

// CommitStaged records what is staged as a new commit with the given message, and
// runs your hooks as git does. It returns the new commit's hash and subject.
func (r *Repo) CommitStaged(ctx context.Context, message, confirmed string, out io.Writer) (Committed, error) {
	if !r.canCommit {
		return Committed{}, fmt.Errorf("%w: committing is not switched on for this handle", ErrForbidden)
	}
	message = cleanMessage(message)
	if strings.TrimSpace(message) == "" {
		return Committed{}, fmt.Errorf("the commit message is empty")
	}
	if err := r.indexIsSafe(); err != nil {
		return Committed{}, err
	}
	if op, err := r.inProgress(ctx); err != nil {
		return Committed{}, err
	} else if op != "" {
		return Committed{}, fmt.Errorf("a %s is in progress; finish it with git", op)
	}
	base, before, err := r.stagedRaw(ctx)
	if err != nil {
		return Committed{}, err
	}
	if len(before) == 0 {
		return Committed{}, fmt.Errorf("nothing is staged, so there is nothing to commit")
	}
	// What was confirmed is what is committed: if what is staged is not
	// what the question was asked about, nothing is.
	if confirmed != "" && fingerprint(base, before) != confirmed {
		return Committed{}, ErrStagedChanged
	}

	subject, _, _ := strings.Cut(strings.TrimSpace(message), "\n")
	done := Committed{Subject: strings.TrimSpace(subject)}
	commitCtx, cancel := context.WithTimeout(ctx, CommitTimeout)
	defer cancel()
	_, err = r.run(commitCtx, Committing, []byte(message), out, CommitCommand...)
	var exit *ExitError
	if errors.As(err, &exit) {
		// What git and the hooks printed is read as text, in the pane, in the
		// app and by an agent: colours and rewritten lines are settled here.
		exit.Stderr = tty.Printed(exit.Stderr)
	}
	head, headErr := r.resolve(ctx, "HEAD")
	switch {
	case err != nil && (headErr != nil || head == base):
		return Committed{}, err
	case err != nil:
		// The commit exists: git was stopped after making it, in a
		// post-commit hook for instance.
		done.Warning = "git was stopped after the commit was made: " + err.Error()
	case headErr != nil:
		done.Warning = "the commit was made, but its hash could not be read: " + headErr.Error()
		return done, nil
	}
	done.Hash = head

	// git reads the index again after the pre-commit hook, so a hook or
	// another program can change what is committed. Compare.
	after, err := r.Run(ctx, ReadOnly, nil, diffCommand("--raw", "-z", "--no-renames", "--no-abbrev", base, head, "--")...)
	if err != nil {
		done.Warning = strings.TrimSpace(done.Warning + " What was committed could not be compared with what was staged: " + err.Error())
		return done, nil
	}
	done.Differs = differing(before, string(after))
	return done, nil
}

// stagedRaw returns what the staged changes are compared with, the last
// commit or the empty tree, and git's raw list of them: for each changed
// path, its modes and object ids before and after.
func (r *Repo) stagedRaw(ctx context.Context) (base, raw string, err error) {
	base, err = r.resolve(ctx, "HEAD")
	if err != nil {
		base = r.emptyTree // the first commit
	}
	out, err := r.Run(ctx, ReadOnly, nil, diffCommand("--cached", "--raw", "-z", "--no-renames", "--no-abbrev", base, "--")...)
	return base, string(out), err
}

// StagedPrint is a fingerprint of what is staged: the commit it is compared
// with, and every staged change down to the content of each file. It
// changes when anything staged does, and only then.
func (r *Repo) StagedPrint(ctx context.Context) (string, error) {
	base, raw, err := r.stagedRaw(ctx)
	if err != nil {
		return "", err
	}
	return fingerprint(base, raw), nil
}

func fingerprint(base, raw string) string {
	sum := sha256.Sum256([]byte(base + "\x00" + raw))
	return hex.EncodeToString(sum[:])
}

// differing returns the paths whose entries differ between two raw lists.
func differing(before, after string) []string {
	entries := func(raw string) map[string]string {
		out := map[string]string{}
		fields := strings.Split(raw, "\x00")
		for i := 0; i+1 < len(fields); i += 2 {
			out[fields[i+1]] = fields[i]
		}
		return out
	}
	was, now := entries(before), entries(after)
	var paths []string
	for path, entry := range now {
		if was[path] != entry {
			paths = append(paths, path)
		}
	}
	for path := range was {
		if _, still := now[path]; !still {
			paths = append(paths, path)
		}
	}
	slices.Sort(paths)
	return paths
}

// cleanMessage takes the control characters out of a message: a carriage
// return is dropped, any other one but the line break and the tab becomes
// U+FFFD, so that it shows where it was.
func cleanMessage(message string) string {
	var b strings.Builder
	for _, c := range message {
		switch {
		case c == '\r':
		case c == '\n' || c == '\t':
			b.WriteRune(c)
		case unicode.IsControl(c), tty.Invisible(c):
			// Shown as U+FFFD in the box, so committed as U+FFFD too.
			b.WriteRune(unicode.ReplacementChar)
		default:
			b.WriteRune(c)
		}
	}
	return b.String()
}

// inProgress names a git operation that is under way and would change what a
// commit means, or returns "".
func (r *Repo) inProgress(ctx context.Context) (string, error) {
	states := []struct{ file, name string }{
		{"MERGE_HEAD", "merge"}, {"CHERRY_PICK_HEAD", "cherry-pick"}, {"REVERT_HEAD", "revert"},
		{"rebase-merge", "rebase"}, {"rebase-apply", "rebase"},
	}
	args := []string{"rev-parse"}
	for _, state := range states {
		args = append(args, "--git-path", state.file)
	}
	out, err := r.Run(ctx, ReadOnly, nil, args...)
	if err != nil {
		return "", err
	}
	paths := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(paths) != len(states) {
		return "", fmt.Errorf("git rev-parse: %d paths for %d questions", len(paths), len(states))
	}
	for i, path := range paths {
		if !filepath.IsAbs(path) {
			path = filepath.Join(r.Root, path)
		}
		if _, err := os.Lstat(path); err == nil {
			return states[i].name, nil
		}
	}
	return "", nil
}

// CommitHooks lists the programs a commit would run, as git finds them with
// your environment: the hooks in the folder your core.hooksPath names (or
// .git/hooks), the hooks your configuration defines, and a signing program
// or file-system monitor. It also names the hook files an agent may have
// edited: ones with changes that are not committed, and ones changed since
// the agent's last turn began, which also covers .git/hooks and folders git
// ignores, such as husky's .husky/_.
func (r *Repo) CommitHooks(ctx context.Context) (HookReport, error) {
	out, err := r.Run(ctx, predicting, nil, hooksQuery...)
	if err != nil {
		return HookReport{}, err
	}
	dir := strings.TrimSuffix(string(out), "\n") // a folder's name can end in a space
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(r.Root, dir)
	}
	var report HookReport
	for _, name := range CommitHookNames {
		path := filepath.Join(dir, name)
		info, err := os.Stat(path) // git follows a link to a hook
		if err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0 {
			report.Hooks = append(report.Hooks, Hook{Name: name, Path: path})
		}
	}
	if err := r.configuredPrograms(ctx, &report); err != nil {
		return HookReport{}, err
	}
	if len(report.Hooks) == 0 {
		return report, nil
	}

	// Which files could alter what runs: anything in the hooks folder or the
	// folder above it, when that is inside the working tree (with husky,
	// .husky/_ runs the scripts in .husky), and the configuration files of
	// the common hook frameworks.
	var folders []string
	if rel, err := filepath.Rel(r.Root, dir); err == nil && filepath.IsLocal(rel) {
		rel = filepath.ToSlash(rel)
		folders = append(folders, rel)
		if parent := filepath.ToSlash(filepath.Dir(rel)); parent != "." && parent != ".git" && !strings.HasPrefix(parent, ".git/") {
			folders = append(folders, parent)
		}
	}
	base, err := r.resolve(ctx, "HEAD")
	if err != nil {
		base = r.emptyTree
	}
	changes, err := r.uncommitted(ctx, base)
	if err != nil {
		return HookReport{}, err
	}
	seen := map[string]bool{}
	for _, change := range changes {
		for _, path := range []string{change.Path, change.OldPath} {
			if path == "" || seen[path] {
				continue
			}
			watched := slices.Contains(hookConfigs, path)
			for _, folder := range folders {
				watched = watched || strings.HasPrefix(path, folder+"/")
			}
			if watched {
				seen[path] = true
				report.Changed = append(report.Changed, path)
			}
		}
	}
	slices.Sort(report.Changed)

	// Hook files changed since the agent's last turn began, whether git
	// tracks them or not.
	if turn, ok, err := r.LastTurn(); err == nil && ok {
		scan := []string{dir}
		if len(folders) == 2 {
			scan = append(scan, filepath.Join(r.Root, filepath.FromSlash(folders[1])))
		}
		for _, folder := range scan {
			entries, err := os.ReadDir(folder)
			if err != nil {
				continue
			}
			for _, entry := range entries {
				path := filepath.Join(folder, entry.Name())
				info, err := os.Lstat(path)
				if err != nil || info.IsDir() || strings.HasSuffix(entry.Name(), ".sample") || !info.ModTime().After(turn.StartedAt) {
					continue // git's examples never run
				}
				name := path
				if rel, err := filepath.Rel(r.Root, path); err == nil && filepath.IsLocal(rel) {
					name = filepath.ToSlash(rel)
				}
				if !seen[name] {
					seen[name] = true
					report.Touched = append(report.Touched, name)
				}
			}
		}
		slices.Sort(report.Touched)
	}
	return report, nil
}

// configuredPrograms adds the hooks your configuration defines for the
// commit's events, and a signing program or file-system monitor.
func (r *Repo) configuredPrograms(ctx context.Context, report *HookReport) error {
	read := func(query []string) (map[string][]string, error) {
		out, err := r.Run(ctx, predicting, nil, query...)
		var exit *ExitError
		if errors.As(err, &exit) && exit.Code == 1 {
			return nil, nil // nothing of the kind is configured
		}
		if err != nil {
			return nil, err
		}
		values := map[string][]string{}
		for _, entry := range strings.Split(string(out), "\x00") {
			if key, value, found := strings.Cut(entry, "\n"); found {
				values[key] = append(values[key], value)
			}
		}
		return values, nil
	}
	hooks, err := read(programsQuery)
	if err != nil {
		return err
	}
	var names []string
	for key := range hooks {
		if name, ok := strings.CutPrefix(key, "hook."); ok && strings.HasSuffix(name, ".event") {
			names = append(names, strings.TrimSuffix(name, ".event"))
		}
	}
	slices.Sort(names)
	for _, event := range CommitHookNames {
		for _, name := range names {
			if slices.Contains(hooks["hook."+name+".event"], event) {
				report.Hooks = append(report.Hooks, Hook{Name: event + ": " + name + " (from git config)"})
			}
		}
	}

	config, err := read(commitConfigQuery)
	if err != nil {
		return err
	}
	last := func(key string) string {
		if values := config[key]; len(values) > 0 {
			return values[len(values)-1]
		}
		return ""
	}
	on := func(value string) bool {
		switch strings.ToLower(value) {
		case "true", "yes", "on", "1":
			return true
		}
		return false
	}
	if on(last("commit.gpgsign")) {
		format := last("gpg.format")
		program := map[string]string{"": "gpg", "openpgp": "gpg", "ssh": "ssh-keygen", "x509": "gpgsm"}[format]
		if format == "" || format == "openpgp" {
			if p := last("gpg.openpgp.program"); p != "" {
				program = p
			}
			if p := last("gpg.program"); p != "" {
				program = p
			}
		} else if p := last("gpg." + format + ".program"); p != "" {
			program = p
		}
		report.Programs = append(report.Programs, "signing: "+program)
	}
	if monitor := last("core.fsmonitor"); monitor != "" && !slices.Contains([]string{"false", "no", "off", "0"}, strings.ToLower(monitor)) {
		report.Programs = append(report.Programs, "file-system monitor: "+monitor)
	}
	return nil
}
