package diff_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
)

func pairs(h diff.Hunk) string {
	var b strings.Builder
	cell := func(l *diff.Line) string {
		if l == nil {
			return "·"
		}
		return l.Text
	}
	for _, row := range diff.Pair(h) {
		fmt.Fprintf(&b, "%s | %s\n", cell(row.Left), cell(row.Right))
	}
	return b.String()
}

func TestPair_PutsReplacementsSideBySide(t *testing.T) {
	f := parse(t, `@@ -1,6 +1,7 @@
 same
-old a
-old b
+new a
+new b
+new c
 middle
-gone
 end
+appended
`)
	got := pairs(f.Hunks[0])
	wantText := strings.Join([]string{
		"same | same",
		"old a | new a",
		"old b | new b",
		"· | new c",
		"middle | middle",
		"gone | ·",
		"end | end",
		"· | appended",
	}, "\n") + "\n"
	if got != wantText {
		t.Errorf("pairs:\n%swant:\n%s", got, wantText)
	}
}

func TestPair_PointsAtTheHunksOwnLines(t *testing.T) {
	f := parse(t, "@@ -1 +1 @@\n-a\n+b\n")
	rows := diff.Pair(f.Hunks[0])
	if rows[0].Left != &f.Hunks[0].Lines[0] || rows[0].Right != &f.Hunks[0].Lines[1] {
		t.Error("Pair must point at the hunk's lines, not copies, so a selection can find them again")
	}
}

func wantPairs(t *testing.T, patch string, want ...string) {
	t.Helper()
	f := parse(t, patch)
	if got, wantText := pairs(f.Hunks[0]), strings.Join(want, "\n")+"\n"; got != wantText {
		t.Errorf("pairs:\n%swant:\n%s", got, wantText)
	}
}

// Seen live: a line was edited and another inserted above it. Paired by
// position, the old line sat beside the inserted one, and its own new
// version was a row lower with nothing beside it.
func TestPair_PutsAnEditedLineBesideItsNewVersion(t *testing.T) {
	wantPairs(t, `@@ -1,3 +1,4 @@
 	}
-	time.Sleep(wait)
+	log.Printf("attempt %d failed", i)
+	time.Sleep(wait * 2)
 }
`,
		"	} | 	}",
		`· | 	log.Printf("attempt %d failed", i)`,
		"	time.Sleep(wait) | 	time.Sleep(wait * 2)",
		"} | }")
}

func TestPair_LeavesARemovedLineAloneBetweenTwoEditedOnes(t *testing.T) {
	wantPairs(t, `@@ -1,3 +1,2 @@
-first := load(path)
-check(first)
-second := parse(first, strict)
+first := load(path, cache)
+second := parse(first, lenient)
`,
		"first := load(path) | first := load(path, cache)",
		"check(first) | ·",
		"second := parse(first, strict) | second := parse(first, lenient)")
}

// Between two lines that were edited, what was removed and what was added
// are a replacement, and stay side by side.
func TestPair_KeepsAReplacementBetweenEditedLinesSideBySide(t *testing.T) {
	wantPairs(t, `@@ -1,3 +1,3 @@
-open(name, read)
-rewind()
-close(name, now)
+open(name, write)
+truncate(0)
+close(name, later)
`,
		"open(name, read) | open(name, write)",
		"rewind() | truncate(0)",
		"close(name, now) | close(name, later)")
}

// The same change indented differently is still the same line.
func TestPair_SeesThroughAChangeOfIndentation(t *testing.T) {
	wantPairs(t, `@@ -1,1 +1,3 @@
-run(job)
+if ready {
+	run(job)
+}
`,
		"· | if ready {",
		"run(job) | 	run(job)",
		"· | }")
}

// An empty line is like every other empty line. Pairing on that would hang
// unrelated blocks on whichever blank lines they happen to contain.
func TestPair_DoesNotMatchLinesOnBeingEmpty(t *testing.T) {
	wantPairs(t, `@@ -1,2 +1,2 @@
-alpha
-
+
+omega
`,
		"alpha | ",
		" | omega")
}

// Matching by likeness compares every removed line of a block with every
// added one. A very large block is paired by position instead.
func TestPair_GoesByPositionInAVeryLargeBlock(t *testing.T) {
	var patch strings.Builder
	patch.WriteString("@@ -1,40 +1,41 @@\n")
	for i := 0; i < 40; i++ {
		fmt.Fprintf(&patch, "-line number %d of the old text\n", i)
	}
	patch.WriteString("+something new at the top\n")
	for i := 0; i < 40; i++ {
		fmt.Fprintf(&patch, "+line number %d of the old text!\n", i)
	}
	f := parse(t, patch.String())

	rows := diff.Pair(f.Hunks[0])

	if len(rows) != 41 || rows[0].Left == nil || rows[0].Right == nil || rows[0].Right.Text != "something new at the top" {
		t.Errorf("a block of 40 against 41 lines was not paired by position: %d rows, first %+v", len(rows), rows[0])
	}
}
