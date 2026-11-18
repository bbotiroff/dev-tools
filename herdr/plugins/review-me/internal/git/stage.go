package git

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// Staging is the one way the plugin writes to a repository, and what it
// writes is git's index: which changes are lined up for the next commit. The
// files of the working tree are never written, nor is anything else under
// .git but the index and the content of what is staged, as new objects.
//
// It happens only for a handle that was given permission (AllowStaging),
// through the two commands below and no others, and only when the reviewer
// presses the key. See allowed and run in run.go for where that is enforced.
//
// Both commands are git's plumbing, and take every name as exactly one path.
// The everyday commands, add and reset, read a name as a pattern: one that is
// a folder covers everything in it, past every check made on the name.

// Refusal says why a file was not staged or unstaged.
type Refusal struct {
	Path   string
	Reason string
}

// The two commands that write the repository's index. Their arguments are
// fixed. What they act on arrives on standard input, separated by NUL, so a
// file name is never an argument and can never be read as an option.
var (
	// One path per record: staged as it is in the working tree, or removed
	// from the index when it is no longer there.
	StageCommand = []string{"update-index", "--add", "--remove", "-z", "--stdin"}
	// One index entry per record, "<mode> <object>\t<path>": the entry is set
	// to exactly that, or removed when the mode is 0.
	UnstageCommand = []string{"update-index", "-z", "--index-info"}
)

// MaxStageBytes is the most file content staged by one key press. git is
// stopped after a fixed time, and hashing more than this could take longer.
// A variable so that tests can lower it.
var MaxStageBytes int64 = 256 << 20

// BeforeWrite runs after the checks and before the index is written. It does
// nothing; tests replace it to change the repository in between.
var BeforeWrite = func() {}

// AllowStaging lets this handle write the repository's index through Stage
// and Unstage. Only the pane calls it. A handle that was not given this, the
// turn hook's for one, cannot stage whatever asks it to.
func (r *Repo) AllowStaging() { r.canStage = true }

// Stage records the named files in the index as they are in the working
// tree; a file that is gone is recorded as deleted. Files that must not be
// staged this way are left out and returned with the reason, and the others
// are staged. If git fails, nothing of the request is staged.
func (r *Repo) Stage(ctx context.Context, paths []string) ([]Refusal, error) {
	if err := r.readyToStage(ctx); err != nil {
		return nil, err
	}
	entries, err := r.indexEntries(ctx)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(r.Root)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	var ok []string
	var refused []Refusal
	total := int64(0)
	for _, path := range paths {
		if reason := entries.refusal(path); reason != "" {
			refused = append(refused, Refusal{path, reason})
			continue
		}
		// The index cannot hold a file and a folder of the same name. git
		// refuses with a message about files and directories; this says
		// what to do instead.
		if above := entries.fileAbove(path); above != "" {
			refused = append(refused, Refusal{path, fmt.Sprintf("is inside %s, which is still recorded as a file; stage the deletion of %s first", above, above)})
			continue
		}
		info, err := root.Lstat(path)
		gone := errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
		switch {
		case gone: // its deletion is staged
		case err != nil:
			refused = append(refused, Refusal{path, "cannot be read: " + err.Error()})
			continue
		case info.IsDir() && entries.entry[path] != "" && !isRepository(root, path):
			// A tracked file replaced by a folder: what is staged is the
			// file's deletion, and nothing of what is in the folder.
		case info.IsDir():
			// A folder has no entry of its own in the index, and one that is a
			// repository would be recorded as a submodule.
			refused = append(refused, Refusal{path, "is a folder or a nested git repository; stage it with git"})
			continue
		case entries.folder[path]:
			refused = append(refused, Refusal{path, fmt.Sprintf("replaces the folder %s/, whose files are still recorded; stage their deletion first", path)})
			continue
		case info.Mode().IsRegular():
			total += info.Size()
		}
		ok = append(ok, path)
	}
	if total > MaxStageBytes {
		return nil, fmt.Errorf("these files hold %d MiB, more than the pane will stage at once (%d MiB); stage them with git",
			total>>20, MaxStageBytes>>20)
	}
	filtered, err := r.filtered(ctx, ok)
	if err != nil {
		return nil, err
	}
	ok, refused = without(ok, filtered), append(refused, filtered...)
	if len(ok) == 0 {
		return refused, nil
	}

	BeforeWrite()
	if _, err := r.Run(ctx, Staging, names(ok), StageCommand...); err != nil {
		return nil, err
	}

	// A file can have been swapped for a repository in the instant between
	// the look above and git reading it, and git records that as a submodule.
	// Anything that is one now is taken out again.
	after, err := r.indexEntries(ctx)
	if err != nil {
		return nil, err
	}
	var records strings.Builder
	for _, path := range ok {
		if after.submodule[path] && !entries.submodule[path] {
			records.WriteString(removal(path, len(r.emptyTree)))
			refused = append(refused, Refusal{path, "became a nested git repository while it was being staged"})
		}
	}
	if records.Len() > 0 {
		if _, err := r.Run(ctx, Staging, []byte(records.String()), UnstageCommand...); err != nil {
			return nil, err
		}
	}
	return refused, nil
}

// Unstage puts the index entry of each named file back to what the last
// commit has, or removes it when the last commit does not have the file. The
// files themselves are left exactly as they are. For a staged rename both
// names are given.
func (r *Repo) Unstage(ctx context.Context, paths []string) ([]Refusal, error) {
	if err := r.readyToStage(ctx); err != nil {
		return nil, err
	}
	entries, err := r.indexEntries(ctx)
	if err != nil {
		return nil, err
	}
	committed, err := r.committedEntries(ctx)
	if err != nil {
		return nil, err
	}

	var refused []Refusal
	var records strings.Builder
	for _, path := range paths {
		reason := entries.refusal(path)
		switch {
		case reason != "":
		case entries.submodule[path] || committed.submodule[path]:
			reason = "is a submodule; unstage it with git"
		case entries.folder[path] || committed.folder[path]:
			// Setting an entry for the name would drop everything staged
			// inside the folder of that name.
			reason = "is the name of a folder as well; unstage it with git"
		default:
			for at := range path { // nor may a file take the place of a folder above it
				if path[at] == '/' && entries.file[path[:at]] {
					reason = "is inside something that is staged as a file; unstage it with git"
				}
			}
		}
		if reason != "" {
			refused = append(refused, Refusal{path, reason})
			continue
		}
		if entry, has := committed.entry[path]; has {
			records.WriteString(entry + "\t" + path + "\x00")
		} else {
			records.WriteString(removal(path, len(r.emptyTree)))
		}
	}
	if records.Len() == 0 {
		return refused, nil
	}
	BeforeWrite()
	if _, err := r.Run(ctx, Staging, []byte(records.String()), UnstageCommand...); err != nil {
		return nil, err
	}
	return refused, nil
}

// readyToStage is what holds before anything is looked at.
func (r *Repo) readyToStage(ctx context.Context) error {
	if !r.canStage {
		return fmt.Errorf("%w: staging is not switched on for this handle", ErrForbidden)
	}
	if err := r.disableFilters(ctx); err != nil { // the configuration may have changed since
		return err
	}
	return r.indexIsSafe()
}

// indexIsSafe is what holds before the index is written. git writes a new
// index beside the old one and renames it into place, following a symbolic
// link to wherever it points. So the index must be an ordinary file, or not
// there yet.
func (r *Repo) indexIsSafe() error {
	info, err := os.Lstat(r.index)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil
	case err != nil:
		return err
	case info.Mode()&fs.ModeSymlink != 0:
		return fmt.Errorf("the repository's index is a symbolic link, and staging through it would write a file where it points: %s", r.index)
	case !info.Mode().IsRegular():
		return fmt.Errorf("the repository's index is not a regular file: %s", r.index)
	}
	return nil
}

// tree is what is known about the paths of the index, or of the last commit.
type tree struct {
	entry      map[string]string // path -> "<mode> <object>", for ordinary files and links
	file       map[string]bool   // every path that has an entry
	folder     map[string]bool   // every folder that has something in it
	submodule  map[string]bool
	conflicted map[string]bool
}

func newTree() *tree {
	return &tree{entry: map[string]string{}, file: map[string]bool{}, folder: map[string]bool{},
		submodule: map[string]bool{}, conflicted: map[string]bool{}}
}

func (t *tree) add(mode, object, path string) {
	t.file[path] = true
	for at := range path {
		if path[at] == '/' {
			t.folder[path[:at]] = true
		}
	}
	if mode == "160000" {
		t.submodule[path] = true
		return
	}
	t.entry[path] = mode + " " + object
}

// refusal is why a name must not be staged or unstaged with a key press, as
// far as the index tells; "" when nothing speaks against it.
func (t *tree) refusal(path string) string {
	switch {
	case strings.HasSuffix(path, "/"):
		return "is a nested git repository; stage it with git" // how git lists one
	case path == "" || path == "." || strings.ContainsRune(path, 0) || !filepath.IsLocal(path) || filepath.Clean(path) != path:
		// Only a name that is one plain path, spelled the one way git spells it.
		return "is not a path inside this repository"
	case t.conflicted[path]:
		// Staging it would tell git the conflict is resolved; unstaging it
		// would throw away what git knows about the conflict.
		return "has a merge conflict; resolve it and stage it with git"
	case t.submodule[path]:
		return "is a submodule; stage it with git"
	}
	return ""
}

// fileAbove returns the nearest folder of path that the index records as a
// file, or "".
func (t *tree) fileAbove(path string) string {
	for at := len(path) - 1; at > 0; at-- {
		if path[at] == '/' && t.file[path[:at]] {
			return path[:at]
		}
	}
	return ""
}

// isRepository reports whether a folder of the working tree is a git
// repository of its own: whether it has a .git in it, of any kind.
func isRepository(root *os.Root, dir string) bool {
	_, err := root.Lstat(dir + "/.git")
	return err == nil
}

// indexEntries reads the whole index: one git call, whatever was asked for.
func (r *Repo) indexEntries(ctx context.Context) (*tree, error) {
	out, err := r.Run(ctx, ReadOnly, nil, "ls-files", "--stage", "-z")
	if err != nil {
		return nil, err
	}
	t := newTree()
	for _, record := range SplitNUL(out) {
		// "<mode> <object> <stage>\t<path>"
		head, path, found := strings.Cut(record, "\t")
		fields := strings.Fields(head)
		if !found || len(fields) != 3 {
			return nil, fmt.Errorf("git ls-files: unexpected record %q", record)
		}
		if fields[2] != "0" {
			t.conflicted[path] = true
			continue
		}
		t.add(fields[0], fields[1], path)
	}
	return t, nil
}

// committedEntries reads every file of the last commit, or nothing when
// there is no commit yet.
func (r *Repo) committedEntries(ctx context.Context) (*tree, error) {
	t := newTree()
	head, err := r.resolve(ctx, "HEAD")
	if err != nil {
		return t, nil // no commit yet: every staged file is new
	}
	out, err := r.Run(ctx, ReadOnly, nil, "ls-tree", "-r", "-z", "--full-tree", head)
	if err != nil {
		return nil, err
	}
	for _, record := range SplitNUL(out) {
		// "<mode> <type> <object>\t<path>"
		head, path, found := strings.Cut(record, "\t")
		fields := strings.Fields(head)
		if !found || len(fields) != 3 {
			return nil, fmt.Errorf("git ls-tree: unexpected record %q", record)
		}
		t.add(fields[0], fields[2], path)
	}
	return t, nil
}

// removal is the record that takes a path out of the index.
func removal(path string, hashLength int) string {
	return "0 " + strings.Repeat("0", hashLength) + "\t" + path + "\x00"
}

// filtered returns the files a filter program applies to.
//
// The plugin never runs filter programs (Git LFS and git-crypt are the common
// ones), and switches them off on every call. Staged like that, such a file
// would be stored as it is on disk: the whole file where a pointer belongs,
// a secret in plain text where it should be encrypted. So it is not staged
// here at all. git is asked which filter a file has; that runs nothing.
//
// This look is what lets the other files of a key press be staged, and names
// the file and its filter. It is not what the rule rests on: while staging,
// git is told that every configured filter is required and has no command,
// so it stops by itself rather than store such a file. See run.
func (r *Repo) filtered(ctx context.Context, paths []string) ([]Refusal, error) {
	if len(paths) == 0 {
		return nil, nil
	}
	out, err := r.Run(ctx, ReadOnly, names(paths), "check-attr", "-z", "--stdin", "filter")
	if err != nil {
		return nil, err
	}
	// Records of three fields: the path, the attribute, its value.
	fields := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	if len(fields) != 3*len(paths) {
		return nil, fmt.Errorf("git check-attr: %d fields for %d files", len(fields), len(paths))
	}
	var refused []Refusal
	for i := 0; i < len(fields); i += 3 {
		if value := fields[i+2]; value != "unspecified" && value != "unset" {
			refused = append(refused, Refusal{fields[i], fmt.Sprintf("uses the filter %q, which this plugin never runs; stage it with git", value)})
		}
	}
	return refused, nil
}

// names writes file names the way the staging command reads them.
func names(paths []string) []byte { return []byte(strings.Join(paths, "\x00") + "\x00") }

// without returns paths minus the refused ones.
func without(paths []string, refused []Refusal) []string {
	if len(refused) == 0 {
		return paths
	}
	skip := map[string]bool{}
	for _, refusal := range refused {
		skip[refusal.Path] = true
	}
	var out []string
	for _, path := range paths {
		if !skip[path] {
			out = append(out, path)
		}
	}
	return out
}
