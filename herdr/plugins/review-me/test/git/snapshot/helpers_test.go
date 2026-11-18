package snapshot_test

import (
	"path/filepath"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

// privateStore is the environment that lets a fixture command read a snapshot.
func privateStore(r *gittest.TestRepo, repo *git.Repo) []string {
	return []string{
		"GIT_OBJECT_DIRECTORY=" + filepath.Join(repo.DataDir(), "objects"),
		"GIT_ALTERNATE_OBJECT_DIRECTORIES=" + filepath.Join(r.Dir, ".git", "objects"),
	}
}

func treeFiles(r *gittest.TestRepo, repo *git.Repo, tree string) []string {
	out := r.GitEnv(privateStore(r, repo), "ls-tree", "-r", "--name-only", "-z", tree)
	return strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
}
