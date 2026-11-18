package commit_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/git/gittest"
)

func TestRepo_StagedPrint_OnlyFollowsWhatIsStaged(t *testing.T) {
	r, repo := gittest.Committable(t)
	r.Write("edited.txt", "ONE\ntwo\n")
	r.Git("add", "edited.txt")
	before, err := repo.StagedPrint(gittest.Ctx)
	if err != nil {
		t.Fatal(err)
	}

	r.Write("kept.txt", "changed, not staged\n")
	r.Write("untracked.txt", "new\n")

	if after, _ := repo.StagedPrint(gittest.Ctx); after != before {
		t.Error("the fingerprint changed although nothing staged did")
	}
}
