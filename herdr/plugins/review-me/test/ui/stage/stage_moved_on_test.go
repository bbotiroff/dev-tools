package stage_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

// Found by an independent review. The list is read when the pane gets the
// focus, not continuously, and an agent keeps working. A file you staged
// after reading it was rewritten by the agent; Space on its staged entry
// unstaged it without the question, and the version you had read was gone.
// Now the files are looked at again first, and if they are not as the list
// shows them, nothing is done but showing them as they are.
func TestModel_MovedOn_IfTheFilesAreNotAsListedNothingIsStagedOrUnstaged(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted][3].Staged = true // main.go, read and staged
	m := uitest.Sized(src, uitest.Wide)
	uitest.GoToRow(t, m, "staged main.go")

	// The agent edits main.go again: it now also has changes that are not staged.
	src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go"})
	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "unstage", src.UnstageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, "changed since", " Changes (4)")

	// Now that it is listed on both sides, the question is asked.
	uitest.GoToRow(t, m, "staged main.go")
	uitest.Press(m, uitest.Space)
	uitest.WantCalls(t, "unstage", src.UnstageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, "y unstages")
}

// What is staged is the file as it is when the key is pressed. If that is no
// longer what the diff on screen showed, nothing is staged until it has been
// shown again.
func TestModel_MovedOn_IfAFileChangedSinceItsDiffWasShownNothingIsStaged(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide) // app/model.go is selected and its diff is on screen
	uitest.WantDrawn(t, m, uitest.Wide, "+new line of app/model.go")

	src.Patches["app/model.go"] = "@@ -1,1 +1,2 @@\n-old line\n+new line of app/model.go\n+something added since\n"
	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, "changed since", "+something added since")

	uitest.Press(m, uitest.Space) // it has been shown as it is now
	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go"})
}
