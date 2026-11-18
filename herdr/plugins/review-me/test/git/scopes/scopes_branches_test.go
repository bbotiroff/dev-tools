package scopes_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_Branches_ListsLocalAndRemoteBranches(t *testing.T) {
	r := gittest.NewTestRepo(t)
	r.Write("a.txt", "a")
	head := r.Commit("first")
	r.Git("branch", "feature/login")
	r.Git("update-ref", "refs/remotes/origin/main", head)
	r.Git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")

	got, err := r.Open().Branches(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"feature/login", "main", "origin/main"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Branches = %v, want %v", got, want)
	}
}
