package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

// The box leaves out git making the commit, and only that: a git your hooks
// start, or a commit made some other way, is one of the programs it lists.
func TestIsCommitProcess_RecognisesOnlyTheCommitThePaneRuns(t *testing.T) {
	cases := []struct {
		words []string
		want  bool
	}{
		{[]string{"/usr/bin/git", "--no-pager", "-c", "gc.auto=0", "-C", "/repo", "commit", "--cleanup=whitespace", "-F", "-"}, true},
		{[]string{"git", "commit", "--cleanup=whitespace", "-F", "-"}, true},
		{[]string{"git", "commit", "-m", "by the agent"}, false},
		{[]string{"/usr/bin/git", "stash", "push", "--keep-index"}, false},
		{[]string{"/bin/sh", "-c", "git", "commit", "--cleanup=whitespace", "-F", "-"}, false},
		{[]string{"commit", "--cleanup=whitespace", "-F", "-"}, false},
		{nil, false},
	}
	for _, c := range cases {
		if got := git.IsCommitProcess(c.words); got != c.want {
			t.Errorf("IsCommitProcess(%q) = %v, want %v", c.words, got, c.want)
		}
	}
}
