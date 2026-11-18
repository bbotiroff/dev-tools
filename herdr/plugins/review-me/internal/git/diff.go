package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strconv"
	"strings"
	"syscall"
)

var (
	// ErrTooLarge means a file or its diff is too big to be worth showing.
	ErrTooLarge = errors.New("too large to show")
	// ErrDirectory means the entry is a directory git lists as one untracked
	// thing: a nested repository.
	ErrDirectory = errors.New("a directory, most likely a nested git repository")
)

const (
	// MaxFileBytes is the largest new file that is read in full.
	MaxFileBytes = 1 << 20
	// maxDiffBytes is the largest diff of one file that is passed on.
	maxDiffBytes = 2 << 20
	// binarySniff is how much of a new file is checked for NUL bytes, the
	// same test git uses to call a file binary.
	binarySniff = 8000
)

// Diff returns the unified diff of one changed file in a scope, in the form
// git prints it, with three lines of context around each change. It compares
// exactly what the last Changes call listed for that scope, so the list and
// its diffs cannot disagree.
func (r *Repo) Diff(ctx context.Context, scope Scope, change Change) ([]byte, error) {
	return r.diff(ctx, scope, change, "-U3")
}

// WholeDiff is Diff with the whole file as context: one hunk that holds every
// line of the file, the changed ones in their places. A file too large for
// that is ErrTooLarge; Diff may still show its changes.
//
// The context asked for is as many lines as a diff may have bytes. Every line
// of a diff takes at least two bytes, so a diff that left part of a file out
// would be over the limit, and refused, anyway.
func (r *Repo) WholeDiff(ctx context.Context, scope Scope, change Change) ([]byte, error) {
	return r.diff(ctx, scope, change, "-U"+strconv.Itoa(maxDiffBytes))
}

func (r *Repo) diff(ctx context.Context, scope Scope, change Change, context string) ([]byte, error) {
	if !r.haveListed || r.listedScope != scope {
		cmp, err := r.compare(ctx, scope)
		if err != nil {
			return nil, err
		}
		r.listed, r.listedScope, r.haveListed, r.outgrown = cmp, scope, true, nil
	}
	if change.Status == '?' {
		return r.untrackedPatch(change.Path)
	}
	if r.outgrown[change.Path] {
		return nil, ErrTooLarge
	}
	if err := r.disableFilters(ctx); err != nil { // the configuration may have changed since
		return nil, err
	}

	trees := r.listed.trees
	if scope.Kind == Uncommitted {
		switch {
		case change.Staged:
			trees = []string{"--cached", trees[0]} // the last commit against the index
		case change.Status == 'U':
			// A conflict: the last commit against the file, markers and all.
		default:
			trees = nil // the index against the working tree
		}
	}
	args := append(diffCommand("--no-color", "-M", context), trees...)
	args = append(args, "--")
	if change.OldPath != "" {
		args = append(args, change.OldPath) // both names, so git sees the rename
	}
	args = append(args, change.Path)
	out, err := r.Run(ctx, r.listed.mode, nil, args...)
	if err != nil {
		return nil, err
	}
	if len(out) > maxDiffBytes {
		return nil, ErrTooLarge
	}
	return out, nil
}

// StagedDiff returns everything that is staged, as one diff against the last
// commit, or against nothing before the first commit. The request for a
// commit message is made of it, and of nothing else. With stat, it returns
// git's summary of the staged files (--stat) instead of the diff.
func (r *Repo) StagedDiff(ctx context.Context, stat bool) ([]byte, error) {
	if err := r.disableFilters(ctx); err != nil { // the configuration may have changed since
		return nil, err
	}
	base, err := r.resolve(ctx, "HEAD")
	if err != nil {
		base = r.emptyTree // no commits yet: everything staged is new
	}
	args := diffCommand("--cached", "--no-color", "-M")
	if stat {
		args = append(args, "--stat")
	}
	return r.Run(ctx, ReadOnly, nil, append(args, base, "--")...)
}

// untrackedPatch describes a file git does not track as a diff in which every
// line is new. git has no "before" for such a file, so the plugin reads it.
//
// This is the one place the plugin reads the content of a file of the working
// tree itself. The file is opened through os.Root, which will not leave the
// repository whatever the path says and whatever symlinks are on the way, and
// without following a final symlink. The checks are then made on the file
// that was opened, not on its name, so nothing can be swapped in between the
// check and the read. A link is shown as the path it points to.
func (r *Repo) untrackedPatch(path string) ([]byte, error) {
	root, err := os.OpenRoot(r.Root)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	name := strings.TrimSuffix(path, "/") // git lists a nested repository as "dir/"
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	var content []byte
	switch {
	case info.IsDir():
		return nil, ErrDirectory
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := root.Readlink(name)
		if err != nil {
			return nil, err
		}
		content = []byte(target)
	default:
		file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		opened, err := file.Stat()
		if err != nil {
			return nil, err
		}
		if !opened.Mode().IsRegular() {
			return nil, fmt.Errorf("%s is not a regular file", path)
		}
		if opened.Size() > MaxFileBytes {
			return nil, ErrTooLarge
		}
		if content, err = io.ReadAll(io.LimitReader(file, MaxFileBytes+1)); err != nil {
			return nil, err
		}
		if len(content) > MaxFileBytes { // it grew while being read
			return nil, ErrTooLarge
		}
	}

	if bytes.IndexByte(content[:min(len(content), binarySniff)], 0) >= 0 {
		return []byte("Binary files /dev/null and b/" + path + " differ\n"), nil
	}
	if len(content) == 0 {
		return nil, nil
	}
	text := string(content)
	endsWithBreak := strings.HasSuffix(text, "\n")
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")

	var patch strings.Builder
	fmt.Fprintf(&patch, "@@ -0,0 +1,%d @@\n", len(lines))
	for _, line := range lines {
		patch.WriteString("+" + line + "\n")
	}
	if !endsWithBreak {
		patch.WriteString("\\ No newline at end of file\n")
	}
	return []byte(patch.String()), nil
}
