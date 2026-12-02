// Package git is the only part of the plugin that runs another program, and
// the only program it runs is git, through the one function execGit.
//
// The plugin runs git on its own, with nobody approving each command, in
// repositories whose files an agent writes. So git must not be allowed to do
// on the plugin's behalf what the plugin itself may not do. Three rules hold
// for every call and are enforced here rather than left to callers:
//
//   - only subcommands on a short allow-list run, none of which can reach a
//     network;
//   - the two subcommands that write for the plugin's own use
//     (update-index, write-tree) run only against its private index and
//     object directory;
//   - the repository's own index is written by exactly two commands with
//     fixed arguments, see stage.go, and only for a handle that was given
//     permission to stage;
//   - a commit is made by exactly one command with fixed arguments, see
//     commit.go, and only for a handle that was given permission to commit.
//     Nothing else in a repository is ever written;
//   - git is configured, on every call but that commit, not to run any other
//     program: no hooks (from the hooks folder or the configuration), no
//     filter programs, no signature checks, no external diff, no pager, no
//     file-system monitor. The commit runs as you would run it, hooks and all.
package git

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var (
	// ErrNotARepo means the directory is not inside a git working tree.
	ErrNotARepo = errors.New("not a git repository")
	// ErrForbidden means a git command was refused before it was run.
	ErrForbidden = errors.New("git command not allowed")

	errNoDataFolder = errors.New("the plugin has no data folder here, so snapshots are unavailable")
)

// readers cannot modify a repository or contact a remote.
var readers = map[string]bool{
	"rev-parse": true, "diff": true, "ls-files": true, "merge-base": true,
	"symbolic-ref": true, "for-each-ref": true, "log": true, "version": true,
	"check-attr": true, "ls-tree": true,
}

// writers modify an index or an object directory. See mode.
var writers = map[string]bool{"update-index": true, "write-tree": true}

// diffCommand starts every diff the plugin asks git for. A diff is where git
// would most readily start another program:
//
//   - an external diff or a text conversion named in the configuration;
//   - for a submodule whose files changed, a second git inside it, which
//     reads the submodule's own configuration and runs what that names. With
//     --ignore-submodules=dirty git only compares which commit the submodule
//     is at, which it can read without starting anything, and
//     --submodule=short keeps it from showing a submodule's change as a diff
//     of the files inside.
func diffCommand(args ...string) []string {
	return append([]string{"diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--submodule=short"}, args...)
}

// programsQuery is one of the two uses of `git config` that are allowed:
// reading which filter drivers and which hooks are configured, so that each
// can be switched off. The other is commitConfigQuery.
var programsQuery = []string{"config", "--null", "--get-regexp", `^(filter\..*\.(clean|smudge|process|required)|hook\..*\.(command|event))$`}

// Mode says which index and object directory a command works on.
type Mode int

const (
	// ReadOnly uses the repository's own index and objects; writers are refused.
	ReadOnly Mode = iota
	// Private points git at the plugin's own copy of the index and its own
	// object directory. Reading commands also see the repository's objects;
	// writing ones do not, see run.
	Private
	// Staging is the repository's own index, for the two commands of stage.go.
	Staging
	// Committing is the one commit command of commit.go.
	Committing
	// predicting is for the read-only questions that tell what that commit
	// will run: they are asked with your environment, as the commit runs.
	predicting
)

const (
	defaultTimeout = 15 * time.Second
	maxStdout      = 64 << 20
	maxStderr      = 64 << 10
	// What a commit prints is kept from its start and its end, where a
	// hook's verdict usually is; the middle of a long report is left out.
	commitHead = 16 << 10
	commitTail = 48 << 10
	// The oldest git with everything relied on here; GIT_NO_LAZY_FETCH is the
	// newest of it.
	minMajor, minMinor = 2, 45
)

// Options placed before the subcommand on every call. Each one closes a way
// for a repository's or user's configuration to make git run a program, write
// to the repository, or use a network.
var hardening = []string{
	"--no-pager",
	"--literal-pathspecs",            // file names are never patterns
	"-c", "core.hooksPath=/dev/null", // no hooks; with husky a hook is a tracked file
	"-c", "core.fsmonitor=false", // may name a program to run
	"-c", "core.splitIndex=false", // a split index is written partly inside .git
	"-c", "diff.autoRefreshIndex=false", // git diff would rewrite the index
	"-c", "log.showSignature=false", // would run gpg.program on signed commits
	"-c", "protocol.allow=never", // no transport of any kind
}

// Repo is one checkout the plugin reads.
type Repo struct {
	Root string // absolute path of the working tree

	bin       string   // absolute path of git
	index     string   // the checkout's index file
	objects   string   // the repository's object directory
	emptyTree string   // hash of the tree with no files, for comparisons against "nothing"
	dataDir   string   // this checkout's folder in the plugin's data; "" disables snapshots
	noFilters []string // -c options that switch off every configured filter driver
	// The same, but saying each filter is required: git then stops rather
	// than store a file that has one. Used when staging.
	failFilters []string
	canStage    bool // this handle may write the repository's index, see stage.go
	canCommit   bool // this handle may make commits, see commit.go

	// The object directory private commands write to, when it is not the
	// usual one. StartTurn snapshots into a fresh directory.
	privateObjects string

	// What the last call to Changes compared, reused by Diff. A Repo is used
	// from one goroutine.
	listed      comparison
	listedScope Scope
	haveListed  bool
	outgrown    map[string]bool // files of the last listing that are now too large to snapshot
}

// DataDir is this checkout's folder in the plugin's data, or "" outside Herdr.
func (r *Repo) DataDir() string { return r.dataDir }

// ExitError is a git command that ran and failed.
type ExitError struct {
	Args   []string
	Code   int
	Stderr string
}

func (e *ExitError) Error() string {
	message := strings.TrimSpace(e.Stderr)
	if i := strings.IndexByte(message, '\n'); i >= 0 {
		message = message[:i]
	}
	return fmt.Sprintf("git %s: exit %d: %s", e.Args[0], e.Code, message)
}

// Open finds the checkout containing dir. dataRoot is the plugin's data
// folder; when it is empty the repository can be read but not snapshotted.
func Open(ctx context.Context, dir, dataRoot string) (*Repo, error) {
	bin, err := exec.LookPath("git")
	if err != nil {
		return nil, fmt.Errorf("git is not installed: %w", err)
	}
	if bin, err = filepath.Abs(bin); err != nil {
		return nil, err
	}
	// A git that lives inside the repository under review is something its
	// files could have put there. It is not run, not even to ask its version.
	if inside, err := insideCheckout(bin, dir); err != nil || inside {
		return nil, fmt.Errorf("refusing to use %s: it is inside the repository to be reviewed", bin)
	}

	version, err := execGit(ctx, bin, dir, nil, nil, nil, nil, ReadOnly, "version")
	if err != nil {
		return nil, err
	}
	if err := CheckVersion(strings.TrimSpace(string(version))); err != nil {
		return nil, err
	}
	out, err := execGit(ctx, bin, dir, nil, nil, nil, nil, ReadOnly,
		"rev-parse", "--path-format=absolute", "--show-toplevel",
		"--absolute-git-dir", "--git-path", "objects", "--show-object-format")
	if err != nil {
		var exit *ExitError
		if errors.As(err, &exit) {
			return nil, fmt.Errorf("%w: %s", ErrNotARepo, dir)
		}
		return nil, err
	}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	if len(lines) != 4 {
		return nil, fmt.Errorf("git rev-parse: unexpected output %q", out)
	}
	// The index is named from the git directory rather than asked for: git
	// answers such a question with symlinks already followed, which would
	// hide an index that is itself a link to somewhere else.
	repo := &Repo{Root: lines[0], bin: bin, index: filepath.Join(lines[1], "index"), objects: lines[2]}
	switch lines[3] {
	case "sha1":
		repo.emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
	case "sha256":
		repo.emptyTree = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"
	default:
		return nil, fmt.Errorf("unsupported git object format %q", lines[3])
	}
	if dataRoot != "" {
		sum := sha256.Sum256([]byte(repo.Root))
		repo.dataDir = filepath.Join(dataRoot, "repos", hex.EncodeToString(sum[:8]))
	}
	if err := repo.disableFilters(ctx); err != nil {
		return nil, err
	}
	return repo, nil
}

// insideCheckout reports whether a file is inside the checkout that contains
// dir, found by looking for .git in dir and its parents. It does not run git.
func insideCheckout(file, dir string) (bool, error) {
	file, err := filepath.EvalSymlinks(file)
	if err != nil {
		return false, err
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		return false, err
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		dir = resolved
	}
	root := dir
	for candidate := dir; ; candidate = filepath.Dir(candidate) {
		if _, err := os.Lstat(filepath.Join(candidate, ".git")); err == nil {
			root = candidate
			break
		}
		if candidate == filepath.Dir(candidate) {
			break
		}
	}
	return file == root || strings.HasPrefix(file, root+string(filepath.Separator)), nil
}

var versionPattern = regexp.MustCompile(`^git version (\d+)\.(\d+)`)

// CheckVersion accepts the output of `git version` if git is new enough.
func CheckVersion(output string) error {
	match := versionPattern.FindStringSubmatch(output)
	if match == nil {
		return fmt.Errorf("could not tell which git this is from %q", output)
	}
	major, _ := strconv.Atoi(match[1])
	minor, _ := strconv.Atoi(match[2])
	if major < minMajor || (major == minMajor && minor < minMinor) {
		return fmt.Errorf("git %d.%d or newer is needed; this is %d.%d", minMajor, minMinor, major, minor)
	}
	return nil
}

// disableFilters finds every filter driver and every hook git has been
// configured with, and prepares the options that switch each one off.
//
// A filter is a program git runs on a file's content, chosen for a file by
// .gitattributes, which is a tracked file. Git LFS is the best known. Without
// this, comparing or snapshotting the working tree would run those programs.
// The price: a file kept in LFS that has been modified is compared as the
// file itself rather than as its LFS pointer.
//
// A hook can also be defined in the configuration (hook.<name>.command, from
// git 2.54), and pointing the hooks folder at /dev/null does not stop it.
// Each one is switched off by name.
func (r *Repo) disableFilters(ctx context.Context) error {
	out, err := execGit(ctx, r.bin, r.Root, nil, nil, nil, nil, ReadOnly, programsQuery...)
	var exit *ExitError
	if errors.As(err, &exit) && exit.Code == 1 {
		r.noFilters, r.failFilters = nil, nil // no filter is configured
		return nil
	}
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	var options, strict []string
	for _, entry := range strings.Split(string(out), "\x00") {
		key, _, _ := strings.Cut(entry, "\n")
		if hook, ok := strings.CutPrefix(key, "hook."); ok {
			dot := strings.LastIndexByte(hook, '.')
			if dot < 0 || seen["hook "+hook[:dot]] {
				continue
			}
			name := hook[:dot]
			seen["hook "+name] = true
			if strings.ContainsAny(name, "=\n") {
				return fmt.Errorf("the hook %q cannot be switched off, so this repository is not opened", name)
			}
			options = append(options, "-c", "hook."+name+".enabled=false")
			strict = append(strict, "-c", "hook."+name+".enabled=false")
			continue
		}
		name := strings.TrimPrefix(key, "filter.")
		dot := strings.LastIndexByte(name, '.')
		if key == "" || dot < 0 { // a driver's name can be empty: [filter ""]
			continue
		}
		if name = name[:dot]; seen[name] {
			continue
		}
		seen[name] = true
		if strings.ContainsAny(name, "=\n") {
			return fmt.Errorf("the filter driver %q cannot be switched off, so this repository is not opened", name)
		}
		for _, program := range []string{"clean", "smudge", "process"} {
			options = append(options, "-c", "filter."+name+"."+program+"=")
			strict = append(strict, "-c", "filter."+name+"."+program+"=")
		}
		options = append(options, "-c", "filter."+name+".required=false")
		// Required, and with no command: git gives up on a file that has
		// this filter instead of storing it unfiltered.
		strict = append(strict, "-c", "filter."+name+".required=true")
	}
	r.noFilters, r.failFilters = options, strict
	return nil
}

// objectsDir is the object directory private commands use.
func (r *Repo) objectsDir() string {
	if r.privateObjects != "" {
		return r.privateObjects
	}
	return filepath.Join(r.dataDir, "objects")
}

// Run executes one git command in this checkout.
func (r *Repo) Run(ctx context.Context, m Mode, stdin []byte, args ...string) ([]byte, error) {
	return r.run(ctx, m, stdin, nil, args...)
}

// run is Run, with a writer that also receives what the commit prints, as it
// prints it. Only the commit uses it; see execGit.
func (r *Repo) run(ctx context.Context, m Mode, stdin []byte, out io.Writer, args ...string) ([]byte, error) {
	var env []string
	config := r.noFilters
	switch m {
	case Staging:
		if !r.canStage {
			return nil, fmt.Errorf("%w: staging is not switched on for this handle", ErrForbidden)
		}
		// Both commands act on what they are given on standard input. One
		// that is given nothing has nothing to do, and must not be left to
		// decide what "nothing" means.
		if len(stdin) == 0 {
			return nil, fmt.Errorf("%w: nothing was named to stage or unstage", ErrForbidden)
		}
		config = r.failFilters
	case Committing:
		if !r.canCommit {
			return nil, fmt.Errorf("%w: committing is not switched on for this handle", ErrForbidden)
		}
		if len(stdin) == 0 {
			return nil, fmt.Errorf("%w: a commit needs a message", ErrForbidden)
		}
		config = nil // as you have it: see commitHardening
	case predicting:
		config = nil // these questions run nothing; they read what the commit will see
	case Private:
		if r.dataDir == "" {
			return nil, errNoDataFolder
		}
		env = []string{
			"GIT_INDEX_FILE=" + filepath.Join(r.dataDir, "index"),
			"GIT_OBJECT_DIRECTORY=" + r.objectsDir(),
		}
		// A command that writes objects must not see the repository's own:
		// asked to write one that is already there, git would update its
		// timestamp instead. Reading commands need them.
		if len(args) > 0 && !writers[args[0]] {
			env = append(env, "GIT_ALTERNATE_OBJECT_DIRECTORIES="+quoteAlternate(r.objects))
		}
	}
	return execGit(ctx, r.bin, r.Root, config, env, stdin, out, m, args...)
}

// quoteAlternate writes one path for GIT_ALTERNATE_OBJECT_DIRECTORIES, which
// is a colon-separated list that accepts double-quoted entries.
func quoteAlternate(path string) string {
	if !strings.ContainsAny(path, `:"\`) {
		return path
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(path) + `"`
}

// commitEnvironment is the environment for the commit, and for the questions
// that predict what it will run: yours, as when you commit yourself, with
// your identity, your global configuration and your locale. Only the
// variables that would point git at another repository, index or object
// store are taken out.
func commitEnvironment(extra []string) []string {
	redirect := []string{"GIT_DIR=", "GIT_WORK_TREE=", "GIT_INDEX_FILE=", "GIT_OBJECT_DIRECTORY=",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES=", "GIT_COMMON_DIR=", "GIT_NAMESPACE="}
	var env []string
	for _, entry := range os.Environ() {
		if !slices.ContainsFunc(redirect, func(prefix string) bool { return strings.HasPrefix(entry, prefix) }) {
			env = append(env, entry)
		}
	}
	return append(env, extra...)
}

// gitEnvironment is the caller's environment without any GIT_* variable. Those
// can redirect git to another repository, index or object store, inject
// configuration, or name programs for git to run.
func gitEnvironment(extra []string) []string {
	var env []string
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, "GIT_") {
			env = append(env, entry)
		}
	}
	env = append(env,
		"GIT_OPTIONAL_LOCKS=0",  // never take a lock just to refresh the index
		"GIT_NO_LAZY_FETCH=1",   // a partial clone must not fetch missing objects
		"GIT_TERMINAL_PROMPT=0", // never ask for credentials
		"LC_ALL=C",
	)
	return append(env, extra...)
}

// capped keeps at most limit bytes and remembers whether more arrived.
type capped struct {
	buf      bytes.Buffer
	limit    int
	overflow bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.limit - c.buf.Len(); room < len(p) {
		c.overflow = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
	} else {
		c.buf.Write(p)
	}
	return len(p), nil
}

// headTail keeps the start and the end of what a command prints, and counts
// what was left out between them.
type headTail struct {
	head, tail       []byte
	headMax, tailMax int
	dropped          int
}

func (h *headTail) Write(p []byte) (int, error) {
	n := len(p)
	if room := h.headMax - len(h.head); room > 0 {
		k := min(room, len(p))
		h.head, p = append(h.head, p[:k]...), p[k:]
	}
	if len(p) > 0 {
		h.tail = append(h.tail, p...)
		if over := len(h.tail) - h.tailMax; over > 0 {
			h.dropped += over
			h.tail = append(h.tail[:0:0], h.tail[over:]...)
		}
	}
	return n, nil
}

// String is what was kept. Where something was left out, the start ends and
// the end begins on a whole line, with a line between them that says how much
// is missing.
func (h *headTail) String() string {
	if h.dropped == 0 {
		return string(h.head) + string(h.tail)
	}
	head, tail, dropped := h.head, h.tail, h.dropped
	if i := bytes.LastIndexByte(head, '\n'); i >= 0 {
		dropped += len(head) - i - 1
		head = head[:i+1]
	}
	if i := bytes.IndexByte(tail, '\n'); i >= 0 {
		dropped += i + 1
		tail = tail[i+1:]
	}
	size := fmt.Sprintf("%d bytes", dropped)
	if dropped >= 1<<10 {
		size = fmt.Sprintf("%d KB", (dropped+1<<9)>>10)
	}
	return string(head) + "… " + size + " left out …\n" + string(tail)
}

// allowed reports whether a git command may be run at all, given which index
// it would work on.
func allowed(args []string, m Mode) bool {
	switch {
	case len(args) == 0:
		return false
	case m == Staging:
		// The repository's own index: these two, argument for argument, and
		// nothing else, not even a command that only reads.
		return slices.Equal(args, StageCommand) || slices.Equal(args, UnstageCommand)
	case m == Committing:
		return slices.Equal(args, CommitCommand)
	case m == predicting:
		return slices.Equal(args, hooksQuery) || slices.Equal(args, programsQuery) || slices.Equal(args, commitConfigQuery)
	case args[0] == "config":
		return slices.Equal(args, programsQuery)
	}
	return readers[args[0]] || (m == Private && writers[args[0]])
}

// execGit is the only place in the plugin where a process is started. out,
// when not nil, also receives what the commit prints, as it prints it; it is
// ignored for every other command.
func execGit(ctx context.Context, bin, dir string, config, env []string, stdin []byte, out io.Writer, m Mode, args ...string) ([]byte, error) {
	if !allowed(args, m) {
		return nil, fmt.Errorf("%w: git %s", ErrForbidden, strings.Join(args, " "))
	}
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, defaultTimeout)
		defer cancel()
	}

	full := append([]string{}, hardening...)
	environment := gitEnvironment
	if m == Committing || m == predicting {
		full = append([]string{}, commitHardening...)
		environment = commitEnvironment
	}
	full = append(full, config...)
	full = append(full, "-C", dir)
	cmd := exec.CommandContext(ctx, bin, append(full, args...)...)
	cmd.Env = environment(env)
	// When its time is up git is first asked to stop, which lets it remove
	// its lock files, the index lock among them; only if it is still there
	// two seconds later is it killed.
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 2 * time.Second
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	stdout := &capped{limit: maxStdout}
	stderr := &capped{limit: maxStderr}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	printed := func() string { return stderr.buf.String() }
	if m == Committing {
		// Hooks print to either. What a refusing hook said is what the
		// reviewer needs to see, so both go into the one report.
		report := &headTail{headMax: commitHead, tailMax: commitTail}
		printed = report.String
		var both io.Writer = report
		if out != nil {
			// And to the pane, while they run. One writer for both, so
			// that exec calls it from one goroutine at a time.
			both = io.MultiWriter(report, out)
		}
		cmd.Stdout, cmd.Stderr = both, both
	}

	err := cmd.Run()
	if ctx.Err() != nil {
		return nil, fmt.Errorf("git %s: %w", args[0], ctx.Err())
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return nil, &ExitError{Args: args, Code: exit.ExitCode(), Stderr: printed()}
	}
	if err != nil {
		return nil, fmt.Errorf("git %s: %w", args[0], err)
	}
	if stdout.overflow {
		return nil, fmt.Errorf("git %s: output is larger than %d MiB", args[0], maxStdout>>20)
	}
	return stdout.buf.Bytes(), nil
}
