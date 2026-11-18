package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_DiffKey_EscFirstDropsTheSelectionThenLeavesTheDiff(t *testing.T) {
	m, store, _ := uitest.Reviewing(t)

	uitest.Press(m, "v", "j", "j", "esc")
	uitest.WantDrawn(t, m, uitest.Medium, "func renewed()") // still in the diff
	uitest.Press(m, "c")
	uitest.Press(m, "single", "enter")
	if got := uitest.Only(t, store); got.Start != got.End {
		t.Errorf("after esc the selection was still %d-%d", got.Start, got.End)
	}

	uitest.Press(m, "esc")
	uitest.WantDrawn(t, m, uitest.Medium, "A  new.txt") // back at the list
}

func TestModel_DiffKey_CursorMovesThroughLinesAndSkipsHunkHeaders(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)
	uitest.Press(m, "enter", "home")
	if got := uitest.CursorText(m); got != "package a" {
		t.Fatalf("home put the cursor on %q, want the first line", got)
	}

	uitest.Press(m, "j", "j")
	if got := uitest.CursorText(m); got != "func old() int { return 1 }" {
		t.Errorf("after j j the cursor is on %q", got)
	}
	uitest.Press(m, "j", "j", "j") // past the end of the first hunk, over the second header
	if got := uitest.CursorText(m); got != "\tkeep()" {
		t.Errorf("crossing into the next hunk landed on %q", got)
	}
	uitest.Press(m, "k")
	if got := uitest.CursorText(m); got != "// end of first hunk" {
		t.Errorf("k across the header landed on %q", got)
	}
	uitest.Press(m, "home", "k")
	if got := uitest.CursorText(m); got != "package a" {
		t.Errorf("k at the top moved to %q", got)
	}
	uitest.Press(m, "end", "j")
	if got := uitest.CursorText(m); got != "}" {
		t.Errorf("j at the bottom moved to %q", got)
	}
}

func TestModel_DiffKey_BracketsJumpBetweenChanges(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)
	uitest.Press(m, "enter", "home", "]")
	if got := uitest.CursorText(m); got != "func old() int { return 1 }" {
		t.Errorf("] from the first line landed on %q, want the first change", got)
	}
	uitest.Press(m, "]")
	if got := uitest.CursorText(m); got != "\tadded()" {
		t.Errorf("] landed on %q, want the next change", got)
	}
	uitest.Press(m, "]")
	if got := uitest.CursorText(m); got != "\tadded()" {
		t.Errorf("] on the last change moved to %q", got)
	}
	uitest.Press(m, "[")
	if got := uitest.CursorText(m); got != "func old() int { return 1 }" {
		t.Errorf("[ landed on %q, want the change before", got)
	}
	uitest.Press(m, "j", "[")
	if got := uitest.CursorText(m); got != "func old() int { return 1 }" {
		t.Errorf("[ inside a change went to %q, want its first line", got)
	}
	uitest.Press(m, "end", "[")
	if got := uitest.CursorText(m); got != "\tadded()" {
		t.Errorf("[ below the last change went to %q, want that change", got)
	}
}

func TestModel_DiffKey_FAndShiftFStepThroughFilesWithoutLeavingTheDiff(t *testing.T) {
	m := uitest.Sized(uitest.NewSource(), uitest.Medium)
	uitest.Press(m, "enter", "f")
	uitest.WantDrawn(t, m, uitest.Medium, "+brand new first line")
	uitest.Press(m, "f")
	uitest.WantDrawn(t, m, uitest.Medium, "renamed from old.go")
	uitest.Press(m, "f") // already the last file
	uitest.WantDrawn(t, m, uitest.Medium, "renamed from old.go")
	uitest.Press(m, "F", "F")
	uitest.WantDrawn(t, m, uitest.Medium, "+func renewed()")
}

func TestModel_DiffKey_ArrowsScrollLongLinesSideways(t *testing.T) {
	src := uitest.NewSource()
	src.Patches["a.go"] = "@@ -1 +1 @@\n-short\n+START" + strings.Repeat(" filler", 30) + " THE_FAR_END\n"
	m := uitest.Sized(src, uitest.Medium)
	uitest.Press(m, "enter")
	uitest.WantDrawn(t, m, uitest.Medium, "START")
	uitest.WantNotDrawn(t, m, uitest.Medium, "THE_FAR_END")

	for i := 0; i < 30; i++ {
		uitest.Press(m, "right")
	}
	uitest.WantDrawn(t, m, uitest.Medium, "THE_FAR_END")
	uitest.WantNotDrawn(t, m, uitest.Medium, "START")

	for i := 0; i < 40; i++ {
		uitest.Press(m, "left")
	}
	uitest.WantDrawn(t, m, uitest.Medium, "START")
}
