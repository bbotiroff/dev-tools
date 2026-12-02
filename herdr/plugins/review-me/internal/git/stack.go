package git

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// stackFileLimit caps how much of gh-stack's stack file is read; a real one
// holds a few hundred bytes per stack.
const stackFileLimit = 4 << 20

// ghStackFile is the part of gh-stack's stack file that is read: each stack's
// trunk and its branches, bottom to top, and whether a branch's pull request
// was merged.
type ghStackFile struct {
	Stacks []struct {
		Trunk struct {
			Branch string `json:"branch"`
		} `json:"trunk"`
		Branches []struct {
			Branch      string `json:"branch"`
			PullRequest *struct {
				Merged bool `json:"merged"`
			} `json:"pullRequest"`
		} `json:"branches"`
	} `json:"stacks"`
}

// stackParent is the branch below the current one in its gh-stack stack, as
// gh stack makes the pull request's base: the nearest branch below that is
// not merged and still exists, else the stack's trunk (origin/<trunk> when
// there is one, as the pull request compares with it). ok is false when the
// stack says nothing: a detached HEAD, no stack file or one that cannot be
// read, a branch in no stack, stacks that disagree, nothing below that
// exists. The file (<common git dir>/gh-stack) is only read, and only when it
// is an ordinary file.
func (r *Repo) stackParent(ctx context.Context) (parent string, ok bool) {
	out, err := r.Run(ctx, ReadOnly, nil, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return "", false
	}
	branch := strings.TrimSpace(string(out))
	if out, err = r.Run(ctx, ReadOnly, nil, "rev-parse", "--path-format=absolute", "--git-common-dir"); err != nil {
		return "", false
	}
	// Like the index: never through a symlink, which could point anywhere,
	// and never a pipe, which could block.
	f, err := os.OpenFile(filepath.Join(strings.TrimSpace(string(out)), "gh-stack"), os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", false
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	data, err := io.ReadAll(io.LimitReader(f, stackFileLimit+1))
	if err != nil || len(data) > stackFileLimit {
		return "", false
	}
	var file ghStackFile
	if json.Unmarshal(data, &file) != nil {
		return "", false
	}
	exists := func(ref string) bool {
		_, err := r.resolve(ctx, ref)
		return err == nil
	}
	isBranch := func(name string) bool { return name != "" && exists("refs/heads/"+name) }
	for _, s := range file.Stacks {
		for i, b := range s.Branches {
			if b.Branch != branch {
				continue
			}
			below := ""
			for j := i - 1; j >= 0 && below == ""; j-- {
				if under := s.Branches[j]; (under.PullRequest == nil || !under.PullRequest.Merged) && isBranch(under.Branch) {
					below = under.Branch
				}
			}
			// The trunk as the pull request sees it: the remote's, which a
			// local trunk left behind would not be.
			if trunk := s.Trunk.Branch; below == "" && trunk != "" {
				if exists("refs/remotes/origin/" + trunk) {
					below = "origin/" + trunk
				} else if isBranch(trunk) {
					below = trunk
				}
			}
			switch {
			case below == "":
			case parent == "":
				parent = below
			case parent != below:
				return "", false // in two stacks that disagree
			}
		}
	}
	return parent, parent != ""
}
