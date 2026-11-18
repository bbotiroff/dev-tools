package stage_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_StageKey_SpaceStagesTheFileUnderTheCursor(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls, []string{"app/model.go"})
	uitest.WantCalls(t, "unstage", src.UnstageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, " Staged (1)", " Changes (3)")
	if got := uitest.CursorRow(m); got != "app/view.go" {
		t.Errorf("after staging, the cursor is on %q, want the next file that is not staged", got)
	}
}

func TestModel_StageKey_SpaceOnAStagedFileUnstagesIt(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)
	uitest.Press(m, uitest.Space)
	uitest.GoToRow(t, m, "staged app/model.go")

	uitest.Press(m, uitest.Space)

	uitest.WantCalls(t, "unstage", src.UnstageCalls, []string{"app/model.go"})
	uitest.WantNotDrawn(t, m, uitest.Wide, "Staged (", "Changes (")
}

// The same file with some changes staged and some not: the other key does
// not bring that back, so this one asks first.
func TestModel_StageKey_AFileInBothSectionsAsksBeforeStagingOrUnstaging(t *testing.T) {
	both := func() (*ui.Model, *uitest.FakeSource) {
		src := uitest.StagingSource()
		src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go", Staged: true})
		return uitest.Sized(src, uitest.Wide), src
	}

	m, src := both()
	uitest.GoToRow(t, m, "main.go")
	uitest.Press(m, uitest.Space)
	uitest.WantCalls(t, "stage", src.StageCalls)
	uitest.WantModal(t, m, "Stage", "main.go", "replaces what is staged", "y stages")
	uitest.Press(m, "n")
	uitest.WantCalls(t, "stage", src.StageCalls)
	uitest.Press(m, uitest.Space, "y")
	uitest.WantCalls(t, "stage", src.StageCalls, []string{"main.go"})

	m, src = both()
	uitest.GoToRow(t, m, "staged main.go")
	uitest.Press(m, uitest.Space)
	uitest.WantCalls(t, "unstage", src.UnstageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, "main.go", "y unstages")
	uitest.Press(m, "y")
	uitest.WantCalls(t, "unstage", src.UnstageCalls, []string{"main.go"})
}

// Staged and not staged is a property of what is uncommitted. The other
// scopes compare the files as they are with some earlier state.
func TestModel_StageKey_StagingWorksOnlyInTheUncommittedScope(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, "b", uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls)
	uitest.WantDrawn(t, m, uitest.Wide, "uncommitted scope")
}

func TestModel_StageKey_SpaceInTheDiffStagesNothing(t *testing.T) {
	src := uitest.StagingSource()
	m := uitest.Sized(src, uitest.Wide)

	uitest.Press(m, "enter", uitest.Space, "v", "j", uitest.Space)

	uitest.WantCalls(t, "stage", src.StageCalls)
	uitest.WantCalls(t, "unstage", src.UnstageCalls)
}

// The plugin writes your repository's index only when you press space. No
// other key does it. Every other key is pressed on its own, plain and with
// every combination of Ctrl, Alt and Shift (the space bar with any of them
// held is another key too), in each state the list can be in and in the
// diff, followed by a "y" in case it asked something. (A long run of mixed
// keys proved too little: a key is only tried where the cursor happens to be
// when its turn comes.)
func TestModel_StageKey_NothingIsStagedOrUnstagedWithoutSpace(t *testing.T) {
	var keys []tty.Key
	for held := 0; held < 8; held++ {
		ctrl, alt, shift := held&1 != 0, held&2 != 0, held&4 != 0
		for r := rune(' '); r <= '~'; r++ {
			if r == ' ' && held == 0 {
				continue // the one key that stages
			}
			keys = append(keys, tty.Key{Rune: r, Ctrl: ctrl, Alt: alt, Shift: shift})
		}
		for name := range uitest.NamedKeys {
			keys = append(keys, tty.Key{Name: name, Ctrl: ctrl, Alt: alt, Shift: shift})
		}
	}
	states := map[string]func(*ui.Model){
		"on a file":              func(m *ui.Model) {},
		"on a staged file":       func(m *ui.Model) { uitest.GoToRow(t, m, "staged app/model.go") },
		"on a folder":            func(m *ui.Model) { uitest.GoToRow(t, m, "app/") },
		"on a heading":           func(m *ui.Model) { uitest.GoToRow(t, m, "Changes (3)") },
		"with rows selected":     func(m *ui.Model) { uitest.GoToRow(t, m, "app/view.go"); uitest.Press(m, "v", "j", "j") },
		"on a file in both":      func(m *ui.Model) { uitest.GoToRow(t, m, "main.go") },
		"in the diff":            func(m *ui.Model) { uitest.Press(m, "enter") },
		"in the diff, selecting": func(m *ui.Model) { uitest.Press(m, "enter", "v", "j") },
	}
	for state, reach := range states {
		for _, key := range keys {
			src := uitest.StagingSource()
			src.ChangeLists[git.Uncommitted][0].Staged = true // app/model.go
			src.ChangeLists[git.Uncommitted] = append(src.ChangeLists[git.Uncommitted], git.Change{Status: 'M', Path: "main.go", Staged: true})
			m := uitest.Sized(src, uitest.Medium) // the list alone: no diff is loaded until one is opened
			reach(m)

			m.Update(key)
			uitest.Press(m, "y")
			m.Update(tty.Paste{Text: " \ny\n"})
			m.Update(tty.Focus{In: true})

			if len(src.StageCalls)+len(src.UnstageCalls) != 0 {
				t.Errorf("%s, the key %q: staged %q, unstaged %q", state, key.String(), src.StageCalls, src.UnstageCalls)
			}
		}
	}
}
