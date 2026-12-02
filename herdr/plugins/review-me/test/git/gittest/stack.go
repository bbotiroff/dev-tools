package gittest

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// WriteStack writes gh-stack's stack file where gh stack keeps it, in the
// repository's common git folder, in its shape: one stack per list, the
// trunk first, then the branches bottom to top. A name ending in " merged"
// is a branch whose pull request was merged.
func WriteStack(r *TestRepo, stacks ...[]string) {
	r.T.Helper()
	type pullRequest struct {
		Number int  `json:"number"`
		Merged bool `json:"merged"`
	}
	type branch struct {
		Branch      string       `json:"branch"`
		Base        string       `json:"base,omitempty"`
		PullRequest *pullRequest `json:"pullRequest,omitempty"`
	}
	type stack struct {
		Trunk    branch   `json:"trunk"`
		Branches []branch `json:"branches"`
	}
	file := struct {
		SchemaVersion int     `json:"schemaVersion"`
		Repository    string  `json:"repository"`
		Stacks        []stack `json:"stacks"`
	}{SchemaVersion: 1, Repository: "owner/repo"}
	for _, names := range stacks {
		s := stack{Trunk: branch{Branch: names[0]}}
		for i, name := range names[1:] {
			b := branch{Branch: name, Base: "0000000000000000000000000000000000000000", PullRequest: &pullRequest{Number: i + 1}}
			if cut, merged := strings.CutSuffix(name, " merged"); merged {
				b.Branch, b.PullRequest.Merged = cut, true
			}
			s.Branches = append(s.Branches, b)
		}
		file.Stacks = append(file.Stacks, s)
	}
	data, err := json.Marshal(file)
	if err != nil {
		r.T.Fatal(err)
	}
	WriteStackFile(r, string(data))
}

// WriteStackFile writes the stack file with exactly this content.
func WriteStackFile(r *TestRepo, content string) {
	r.T.Helper()
	common := r.Git("rev-parse", "--path-format=absolute", "--git-common-dir")
	if err := os.WriteFile(filepath.Join(common, "gh-stack"), []byte(content), 0o644); err != nil {
		r.T.Fatal(err)
	}
}
