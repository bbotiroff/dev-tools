package scopes_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Log_ListsCommitsNewestFirst(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "1")
	c1 := r.Commit("first commit")
	r.Write("a.txt", "2")
	c2 := r.Commit("second: with | odd \"characters\"")

	commits, err := r.Open().Log(gittest.Ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(commits) != 2 {
		t.Fatalf("got %d commits, want 2: %+v", len(commits), commits)
	}
	if commits[0].Hash != c2 || commits[1].Hash != c1 {
		t.Errorf("order = %s, %s; want newest first", commits[0].Hash, commits[1].Hash)
	}
	if commits[0].Subject != "second: with | odd \"characters\"" || commits[0].Author != "Test" {
		t.Errorf("commit = %+v", commits[0])
	}
	if len(commits[0].Short) < 7 || commits[0].Date == "" {
		t.Errorf("short hash or date missing: %+v", commits[0])
	}
}

func TestRepo_Log_BeforeTheFirstCommitIsEmpty(t *testing.T) {
	r := gittest.NewTestRepo(t)
	commits, err := r.Open().Log(gittest.Ctx, 10)
	if err != nil || len(commits) != 0 {
		t.Errorf("Log = %+v, %v; want empty", commits, err)
	}
}

func TestRepo_Log_RespectsTheLimit(t *testing.T) {
	r := gittest.NewTestRepo(t)
	for _, message := range []string{"one", "two", "three"} {
		r.Commit(message)
	}
	commits, err := r.Open().Log(gittest.Ctx, 2)
	if err != nil || len(commits) != 2 {
		t.Errorf("got %d commits, %v; want 2", len(commits), err)
	}
}
