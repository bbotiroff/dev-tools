package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
)

// ErrNoBase means no branch could be found to compare the current one with.
var ErrNoBase = errors.New("no base branch found")

// Kind is what a scope compares.
type Kind int

const (
	// Uncommitted is the working tree against the last commit.
	Uncommitted Kind = iota
	// Branch is the working tree against where the branch left its base.
	Branch
	// LastTurn is the working tree against how it was when the agent's latest turn began.
	LastTurn
	// Commits is one commit, or a range of commits, against its parent.
	Commits
)

// Scope selects the set of changes to review.
type Scope struct {
	Kind Kind
	Base string // Branch: the branch or revision to compare with
	From string // Commits: the oldest commit of the range
	To   string // Commits: the newest commit of the range
}

// Change is one changed file.
type Change struct {
	Status  byte   // A added, M modified, D deleted, R renamed, C copied, T type changed, U unmerged, ? untracked
	Path    string // relative to the repository root
	OldPath string // where a renamed or copied file came from
	// Staged is set in the uncommitted scope for a change that is in git's
	// index, waiting to be committed. The same file can be listed twice: once
	// for what is staged of it, once for what is not.
	Staged bool
}

// Commit is one entry of the commit list.
type Commit struct {
	Hash, Short, Date, Author, Subject string
}

// comparison is what a scope comes down to for git: one tree to compare the
// working tree with, or two trees to compare with each other.
type comparison struct {
	mode        Mode
	trees       []string
	workingTree bool // the new side is the working tree, so untracked files count
}

// Changes lists the files a scope changed, sorted by path. The comparison it
// resolves is remembered, so that Diff shows exactly what was listed.
func (r *Repo) Changes(ctx context.Context, scope Scope) ([]Change, error) {
	if err := r.disableFilters(ctx); err != nil { // the configuration may have changed since
		return nil, err
	}
	cmp, err := r.compare(ctx, scope)
	if err != nil {
		return nil, err
	}
	r.listed, r.listedScope, r.haveListed, r.outgrown = cmp, scope, true, nil
	if scope.Kind == Uncommitted {
		return r.uncommitted(ctx, cmp.trees[0])
	}

	changes, err := r.nameStatus(ctx, cmp.mode, cmp.trees...)
	if err != nil {
		return nil, err
	}
	if scope.Kind == LastTurn {
		r.markOutgrown(changes)
	}
	if cmp.workingTree {
		untracked, err := r.untracked(ctx, cmp.mode)
		if err != nil {
			return nil, err
		}
		for _, path := range untracked {
			changes = append(changes, Change{Status: '?', Path: path})
		}
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].Path < changes[j].Path })
	return changes, nil
}

// uncommitted lists what differs from the last commit in the two parts git
// itself keeps it in: what is staged in the index, waiting to be committed,
// and what is not. A file can be in both. Staged changes come first.
func (r *Repo) uncommitted(ctx context.Context, base string) ([]Change, error) {
	staged, err := r.nameStatus(ctx, ReadOnly, "--cached", base)
	if err != nil {
		return nil, err
	}
	unstaged, err := r.nameStatus(ctx, ReadOnly) // the index against the working tree
	if err != nil {
		return nil, err
	}
	untracked, err := r.untracked(ctx, ReadOnly)
	if err != nil {
		return nil, err
	}

	// A file with a merge conflict is neither staged nor simply changed. git
	// reports it from both sides, and more than once; it is listed once.
	conflicted := map[string]bool{}
	for _, change := range append(append([]Change{}, staged...), unstaged...) {
		if change.Status == 'U' {
			conflicted[change.Path] = true
		}
	}
	var changes []Change
	for _, change := range staged {
		if !conflicted[change.Path] {
			change.Staged = true
			changes = append(changes, change)
		}
	}
	for _, change := range unstaged {
		if !conflicted[change.Path] {
			changes = append(changes, change)
		}
	}
	for path := range conflicted {
		changes = append(changes, Change{Status: 'U', Path: path})
	}
	for _, path := range untracked {
		changes = append(changes, Change{Status: '?', Path: path})
	}
	sort.SliceStable(changes, func(i, j int) bool {
		if changes[i].Staged != changes[j].Staged {
			return changes[i].Staged
		}
		return changes[i].Path < changes[j].Path
	})
	return changes, nil
}

// markOutgrown corrects what the last-turn scope says about files that were
// in the turn-start snapshot and are left out of the one taken now because
// they have since grown past the size limit. The comparison alone would call
// them deleted. They are there, and changed, but too large to show.
func (r *Repo) markOutgrown(changes []Change) {
	root, err := os.OpenRoot(r.Root)
	if err != nil {
		return
	}
	defer root.Close()
	for i := range changes {
		if changes[i].Status != 'D' {
			continue
		}
		if info, err := root.Lstat(changes[i].Path); err == nil && info.Mode().IsRegular() {
			changes[i].Status = 'M'
			if r.outgrown == nil {
				r.outgrown = map[string]bool{}
			}
			r.outgrown[changes[i].Path] = true
		}
	}
}

// compare resolves a scope to the trees git has to compare.
func (r *Repo) compare(ctx context.Context, scope Scope) (comparison, error) {
	switch scope.Kind {
	case Uncommitted:
		base, err := r.resolve(ctx, "HEAD")
		if err != nil {
			base = r.emptyTree // no commits yet: everything is new
		}
		return comparison{mode: ReadOnly, trees: []string{base}, workingTree: true}, nil

	case Branch:
		head, err := r.resolve(ctx, "HEAD")
		if err != nil {
			return comparison{}, errors.New("this repository has no commits yet")
		}
		base, err := r.resolve(ctx, scope.Base)
		if err != nil {
			return comparison{}, err
		}
		out, err := r.Run(ctx, ReadOnly, nil, "merge-base", head, base)
		if err != nil {
			return comparison{}, fmt.Errorf("%s and the current branch have no common history", scope.Base)
		}
		return comparison{mode: ReadOnly, trees: []string{strings.TrimSpace(string(out))}, workingTree: true}, nil

	case Commits:
		oldest, err := r.resolve(ctx, scope.From)
		if err != nil {
			return comparison{}, err
		}
		newest, err := r.resolve(ctx, scope.To)
		if err != nil {
			return comparison{}, err
		}
		parent, err := r.resolve(ctx, oldest+"^")
		if err != nil {
			parent = r.emptyTree // the first commit of the repository has no parent
		}
		return comparison{mode: ReadOnly, trees: []string{parent, newest}}, nil

	case LastTurn:
		turn, now, err := r.turnTrees(ctx)
		if err != nil {
			return comparison{}, err
		}
		return comparison{mode: Private, trees: []string{turn, now}}, nil
	}
	return comparison{}, fmt.Errorf("unknown scope %d", scope.Kind)
}

// resolve turns a revision the user or the config named into a commit hash.
// Only hashes are ever passed on to other git commands, so a "revision" such
// as --output=/some/file can never be read by git as an option.
func (r *Repo) resolve(ctx context.Context, revision string) (string, error) {
	out, err := r.Run(ctx, ReadOnly, nil, "rev-parse", "--verify", "--quiet", "--end-of-options", revision+"^{commit}")
	hash := strings.TrimSpace(string(out))
	if err != nil || !isHash(hash) {
		return "", fmt.Errorf("unknown revision %q", revision)
	}
	return hash, nil
}

func isHash(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// nameStatus lists the files that differ between one tree and the working
// tree, or between two trees.
func (r *Repo) nameStatus(ctx context.Context, m Mode, trees ...string) ([]Change, error) {
	args := append(append(diffCommand("--name-status", "-z", "-M"), trees...), "--")
	out, err := r.Run(ctx, m, nil, args...)
	if err != nil {
		return nil, err
	}
	// Records are NUL-separated: a status, then one path, or two for a rename or copy.
	fields := strings.Split(string(out), "\x00")
	var changes []Change
	for i := 0; i < len(fields) && fields[i] != ""; {
		status := fields[i][0]
		paths := 1
		if status == 'R' || status == 'C' {
			paths = 2
		}
		if i+paths >= len(fields) {
			return nil, fmt.Errorf("git diff: truncated output")
		}
		change := Change{Status: status, Path: fields[i+paths]}
		if paths == 2 {
			change.OldPath = fields[i+1]
		}
		changes = append(changes, change)
		i += paths + 1
	}
	return changes, nil
}

// untracked lists files git does not track and does not ignore.
func (r *Repo) untracked(ctx context.Context, m Mode) ([]string, error) {
	out, err := r.Run(ctx, m, nil, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, err
	}
	return SplitNUL(out), nil
}

func SplitNUL(out []byte) []string {
	var items []string
	for _, item := range strings.Split(string(out), "\x00") {
		if item != "" {
			items = append(items, item)
		}
	}
	return items
}

// DefaultBase is the branch to compare with when none was chosen: in a
// gh-stack stack the branch below (stackParent), else the remote's default
// branch, else main, else master.
func (r *Repo) DefaultBase(ctx context.Context) (string, error) {
	if parent, ok := r.stackParent(ctx); ok {
		return parent, nil
	}
	if out, err := r.Run(ctx, ReadOnly, nil, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"); err == nil {
		// origin/HEAD can outlive the branch it names.
		if name := strings.TrimSpace(string(out)); name != "" {
			if _, err := r.resolve(ctx, name); err == nil {
				return name, nil
			}
		}
	}
	for _, name := range []string{"main", "master"} {
		if _, err := r.resolve(ctx, name); err == nil {
			return name, nil
		}
	}
	return "", ErrNoBase
}

// Branches lists local and remote branches by short name.
func (r *Repo) Branches(ctx context.Context) ([]string, error) {
	out, err := r.Run(ctx, ReadOnly, nil, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, ref := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		switch {
		case strings.HasSuffix(ref, "/HEAD"): // a remote's pointer to its default branch
		case strings.HasPrefix(ref, "refs/heads/"):
			names = append(names, strings.TrimPrefix(ref, "refs/heads/"))
		case strings.HasPrefix(ref, "refs/remotes/"):
			names = append(names, strings.TrimPrefix(ref, "refs/remotes/"))
		}
	}
	return names, nil
}

// Log lists up to limit commits of the current branch, newest first.
func (r *Repo) Log(ctx context.Context, limit int) ([]Commit, error) {
	if _, err := r.resolve(ctx, "HEAD"); err != nil {
		return nil, nil // no commits yet
	}
	const separator = "\x1f"
	out, err := r.Run(ctx, ReadOnly, nil, "log", "--no-show-signature", "-z", "-n", strconv.Itoa(limit), "--date=short",
		"--format=%H%x1f%h%x1f%ad%x1f%an%x1f%s")
	if err != nil {
		return nil, err
	}
	var commits []Commit
	for _, record := range SplitNUL(out) {
		fields := strings.SplitN(record, separator, 5)
		if len(fields) != 5 {
			return nil, fmt.Errorf("git log: unexpected record %q", record)
		}
		commits = append(commits, Commit{Hash: fields[0], Short: fields[1], Date: fields[2], Author: fields[3], Subject: fields[4]})
	}
	return commits, nil
}
