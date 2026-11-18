package git

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

var (
	// ErrNoTurn means no agent turn has been recorded for this checkout.
	ErrNoTurn = errors.New("no turn recorded")
	// ErrBusy means another snapshot of this checkout is in progress.
	ErrBusy = errors.New("another snapshot is running")

	// LockWait is how long to wait for another snapshot to finish.
	LockWait = 2 * time.Second

	// MaxUntrackedTotal bounds how much new, untracked content one snapshot
	// copies, so that a folder that should have been ignored (node_modules,
	// build output) is not copied in full at every turn.
	MaxUntrackedTotal = 64 << 20
)

const (
	// MaxUntrackedBytes keeps a stray large new file from being copied into
	// the plugin's data on every turn. Larger untracked files are left out of
	// snapshots; the last-turn scope shows them as changed but not their content.
	MaxUntrackedBytes = 1 << 20
	// maxIndexBytes is the largest index file that is copied.
	maxIndexBytes = 1 << 30
	// staleLock is when a lock is taken to belong to a process that died. It
	// is well above the longest a snapshot can take.
	staleLock = 5 * time.Minute
)

// Turn records how the working tree looked when an agent's turn began.
type Turn struct {
	Tree      string    `json:"tree"`
	StartedAt time.Time `json:"started_at"`
	PaneID    string    `json:"pane_id"`
}

// Snapshot records the working tree as a git tree and returns its hash.
//
// Nothing is written to the repository. The checkout's index is copied into
// the plugin's data folder, and git then updates that copy and writes the new
// objects into the plugin's own object directory.
func (r *Repo) Snapshot(ctx context.Context) (string, error) {
	unlock, err := r.lock()
	if err != nil {
		return "", err
	}
	defer unlock()
	return r.snapshot(ctx)
}

// StartTurn records the working tree as the starting point of a new turn,
// replacing the previous one.
//
// The new snapshot is built in a directory of its own and only takes the
// previous turn's place once it is complete. A turn start that fails leaves
// the last turn exactly as it was.
func (r *Repo) StartTurn(ctx context.Context, paneID string, now time.Time) (Turn, error) {
	unlock, err := r.lock()
	if err != nil {
		return Turn{}, err
	}
	defer unlock()

	current := filepath.Join(r.dataDir, "objects")
	fresh := filepath.Join(r.dataDir, "objects.new")
	if err := os.RemoveAll(fresh); err != nil {
		return Turn{}, err
	}
	defer os.RemoveAll(fresh) // a no-op once it has been moved into place

	r.privateObjects = fresh
	tree, err := r.snapshot(ctx)
	r.privateObjects = ""
	if err != nil {
		return Turn{}, err
	}
	// Only the latest turn is kept, so its predecessor's objects can go.
	if err := os.RemoveAll(current); err != nil {
		return Turn{}, err
	}
	if err := os.Rename(fresh, current); err != nil {
		return Turn{}, err
	}
	turn := Turn{Tree: tree, StartedAt: now, PaneID: paneID}
	encoded, err := json.Marshal(turn)
	if err != nil {
		return Turn{}, err
	}
	return turn, writeFileAtomic(filepath.Join(r.dataDir, "turn.json"), encoded)
}

// LastTurn returns the recorded turn, if there is one.
func (r *Repo) LastTurn() (Turn, bool, error) {
	if r.dataDir == "" {
		return Turn{}, false, nil
	}
	encoded, err := os.ReadFile(filepath.Join(r.dataDir, "turn.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return Turn{}, false, nil
	}
	if err != nil {
		return Turn{}, false, err
	}
	var turn Turn
	if err := json.Unmarshal(encoded, &turn); err != nil || !isHash(turn.Tree) {
		return Turn{}, false, fmt.Errorf("the recorded turn is unreadable: %s", filepath.Join(r.dataDir, "turn.json"))
	}
	return turn, true, nil
}

// turnTrees returns the tree recorded when the latest turn began and a fresh
// snapshot of the working tree, the two sides of the last-turn scope.
func (r *Repo) turnTrees(ctx context.Context) (turnStart, now string, err error) {
	turn, ok, err := r.LastTurn()
	if err != nil {
		return "", "", err
	}
	if !ok {
		return "", "", ErrNoTurn
	}
	unlock, err := r.lock()
	if err != nil {
		return "", "", err
	}
	defer unlock()

	now, err = r.snapshot(ctx)
	return turn.Tree, now, err
}

// snapshot does the work of Snapshot; the caller holds the lock.
func (r *Repo) snapshot(ctx context.Context) (string, error) {
	if err := r.disableFilters(ctx); err != nil { // the configuration may have changed since
		return "", err
	}
	if err := os.MkdirAll(r.objectsDir(), 0o700); err != nil {
		return "", err
	}
	if err := r.copyIndex(); err != nil {
		return "", err
	}

	// Tracked files: record every modification and deletion. They are listed
	// first and then given to git one exact path each. "git add -u" would do
	// both at once, but for a submodule it starts a second git inside it,
	// which runs whatever the submodule's own configuration names.
	changed, err := r.Run(ctx, Private, nil, diffCommand("--name-only", "-z")...)
	if err != nil {
		return "", err
	}
	if paths := SplitNUL(changed); len(paths) > 0 {
		if _, err := r.Run(ctx, Private, names(paths), StageCommand...); err != nil {
			return "", err
		}
	}
	// Untracked files: add the ones that are not ignored, readable and not
	// too large. A file can disappear between being listed and being added,
	// which fails the add, so the listing is redone once.
	for attempt := 0; attempt < 2; attempt++ {
		if err = r.addUntracked(ctx); err == nil {
			break
		}
	}
	if err != nil {
		return "", err
	}

	// --missing-ok: the unchanged files' objects are in the repository, which
	// this command deliberately cannot see.
	out, err := r.Run(ctx, Private, nil, "write-tree", "--missing-ok")
	if err != nil {
		return "", err
	}
	tree := strings.TrimSpace(string(out))
	if !isHash(tree) {
		return "", fmt.Errorf("git write-tree: unexpected output %q", out)
	}
	return tree, nil
}

// copyIndex starts the private index from the checkout's own, so that git
// only has to look at files that changed since it was written.
//
// The index is opened without following a symlink and must be a regular file:
// a link could point anywhere on the machine.
func (r *Repo) copyIndex() error {
	private := filepath.Join(r.dataDir, "index")
	source, err := os.OpenFile(r.index, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if errors.Is(err, fs.ErrNotExist) { // nothing has ever been staged
		if err := os.Remove(private); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("the repository's index cannot be read (is it a symbolic link?): %w", err)
	}
	defer source.Close()
	info, err := source.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > maxIndexBytes {
		return fmt.Errorf("the repository's index is not a regular file of a reasonable size: %s", r.index)
	}

	temp, err := os.CreateTemp(r.dataDir, "index.tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name()) // a no-op once the rename has happened
	if _, err := io.Copy(temp, io.LimitReader(source, maxIndexBytes)); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), private)
}

// addUntracked adds the untracked files worth keeping to the private index.
func (r *Repo) addUntracked(ctx context.Context) error {
	untracked, err := r.untracked(ctx, Private)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(r.Root)
	if err != nil {
		return err
	}
	defer root.Close()

	var paths strings.Builder
	total := int64(0)
	for _, path := range untracked {
		info, err := root.Lstat(path)
		if err != nil {
			continue // removed since it was listed
		}
		switch {
		case info.Mode()&fs.ModeSymlink != 0: // stored as the link, never followed
		case !info.Mode().IsRegular(), info.Size() > MaxUntrackedBytes:
			continue
		case total+info.Size() > int64(MaxUntrackedTotal):
			continue
		default:
			// git add fails as a whole on one file it cannot read.
			file, err := root.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
			if err != nil {
				continue
			}
			file.Close()
			total += info.Size()
		}
		paths.WriteString(path)
		paths.WriteByte(0)
	}
	if paths.Len() == 0 {
		return nil
	}
	_, err = r.Run(ctx, Private, []byte(paths.String()), StageCommand...)
	return err
}

// lock makes snapshots of one checkout take turns. It returns the function
// that releases the lock.
func (r *Repo) lock() (func(), error) {
	if r.dataDir == "" {
		return nil, errNoDataFolder
	}
	if err := os.MkdirAll(r.dataDir, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(r.dataDir, "lock")
	deadline := time.Now().Add(LockWait)
	for {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			file.Close()
			return func() { os.Remove(path) }, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		if info, statErr := os.Stat(path); statErr == nil && time.Since(info.ModTime()) > staleLock {
			os.Remove(path) // left behind by a process that was killed
			continue
		}
		if time.Now().After(deadline) {
			return nil, ErrBusy
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// writeFileAtomic replaces a file so that readers see the old or the new
// content, never a partial write.
func writeFileAtomic(path string, content []byte) error {
	temp, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name()) // a no-op once the rename has happened
	if _, err := temp.Write(content); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}
