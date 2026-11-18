package stage_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// "git mv" stages a new name and the removal of the old one. Unstaging the
// entry takes both back; with only the new name, the removal stayed staged.
func TestModel_Apply_UnstagingARenamedFileNamesBothItsNames(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted] = []git.Change{{Status: 'R', Path: "new.go", OldPath: "old.go", Staged: true}}
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "unstage", src.UnstageCalls, []string{"new.go", "old.go"})
}

func TestModel_Apply_AfterAStagingErrorTheListIsReadAgain(t *testing.T) {
	src := uitest.StagingSource()
	src.StageErr = errors.New("git update-index: exit 128: fatal: Unable to process path app/model.go")
	m := uitest.Sized(src, uitest.Wide)
	// Whatever happened to the repository in the meantime is shown, not assumed.
	stale := append([]git.Change(nil), src.ChangeLists[git.Uncommitted]...)
	afterError := append(append([]git.Change(nil), stale...), git.Change{Status: 'A', Path: "elsewhere.go", Staged: true})
	src.AfterStage = func() { src.ChangeLists[git.Uncommitted] = afterError }

	uitest.Press(m, uitest.Space)

	uitest.WantDrawn(t, m, uitest.Wide, "Not staged", "Unable to process path", " Staged (1)")
}

func TestModel_Apply_FilesThatAreRefusedAreNamedAndTheOthersStaged(t *testing.T) {
	src := uitest.StagingSource()
	src.Refuse = map[string]string{"docs/notes.md": `uses the filter "lfs", which this plugin never runs; stage it with git`}
	m := uitest.Sized(src, uitest.Wide)
	uitest.GoToRow(t, m, "app/model.go")

	uitest.Press(m, "v", "end", uitest.Space)

	message := strings.Join(strings.Fields(uitest.DrawnText(m, uitest.Wide)), " ")
	for _, want := range []string{"Staged 3 files", "Not staged: docs/notes.md", `uses the filter "lfs"`} {
		if !strings.Contains(message, want) {
			t.Errorf("the message does not say %q:\n%s", want, uitest.DrawnText(m, uitest.Wide))
		}
	}
	uitest.WantDrawn(t, m, uitest.Wide, " Staged (3)", " Changes (1)")
}

func TestModel_Apply_AStagingErrorIsShownAndTheListStaysAsItIs(t *testing.T) {
	src := uitest.StagingSource()
	src.StageErr = errors.New("git add: exit 128: fatal: Unable to create '.git/index.lock': File exists.")
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, uitest.Space)

	uitest.WantDrawn(t, m, uitest.Wide, "Not staged", "index.lock")
	uitest.WantNotDrawn(t, m, uitest.Wide, "Staged (")
	if got := uitest.CursorRow(m); got != "app/model.go" {
		t.Errorf("after a failed staging the cursor is on %q", got)
	}
}
