package diff_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
)

// show prints a parsed file compactly: one line per diff line, as
// "<old>|<new> <sign><text>", with hunks introduced by their header.
func show(f diff.File) string {
	var b strings.Builder
	if f.Binary {
		b.WriteString("binary\n")
	}
	for _, note := range f.Notes {
		b.WriteString("note: " + note + "\n")
	}
	for _, h := range f.Hunks {
		section := ""
		if h.Section != "" {
			section = " " + h.Section
		}
		fmt.Fprintf(&b, "@@ -%d,%d +%d,%d @@%s\n", h.OldStart, h.OldLines, h.NewStart, h.NewLines, section)
		for _, l := range h.Lines {
			sign := map[diff.Kind]string{diff.Context: " ", diff.Added: "+", diff.Removed: "-"}[l.Kind]
			end := ""
			if l.NoNewline {
				end = " [no newline]"
			}
			fmt.Fprintf(&b, "%d|%d %s%s%s\n", l.Old, l.New, sign, l.Text, end)
		}
	}
	return b.String()
}

func want(t *testing.T, f diff.File, lines ...string) {
	t.Helper()
	wantText := strings.Join(lines, "\n") + "\n"
	if got := show(f); got != wantText {
		t.Errorf("parsed:\n%swant:\n%s", got, wantText)
	}
}

func TestParse_NumbersEveryLine(t *testing.T) {
	f := parse(t, `diff --git a/main.go b/main.go
index 1111111..2222222 100644
--- a/main.go
+++ b/main.go
@@ -3,5 +3,6 @@ func main() {
 	a := 1
-	b := 2
+	b := 3
+	c := 4
 	fmt.Println(a)

 }
`)
	want(t, f,
		"@@ -3,5 +3,6 @@ func main() {",
		"3|3  \ta := 1",
		"4|0 -\tb := 2",
		"0|4 +\tb := 3",
		"0|5 +\tc := 4",
		"5|6  \tfmt.Println(a)",
		"6|7  ",
		"7|8  }",
	)
}

func TestParse_SeveralHunks(t *testing.T) {
	f := parse(t, `diff --git a/x b/x
--- a/x
+++ b/x
@@ -1,2 +1,2 @@
-one
+ONE
 two
@@ -10 +10,2 @@ section
 ten
+eleven
`)
	want(t, f,
		"@@ -1,2 +1,2 @@",
		"1|0 -one",
		"0|1 +ONE",
		"2|2  two",
		"@@ -10,1 +10,2 @@ section",
		"10|10  ten",
		"0|11 +eleven",
	)
}

func TestParse_NewAndDeletedFiles(t *testing.T) {
	added := parse(t, `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+first
+second
`)
	want(t, added, "@@ -0,0 +1,2 @@", "0|1 +first", "0|2 +second")

	deleted := parse(t, `diff --git a/old.txt b/old.txt
deleted file mode 100644
--- a/old.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-first
-second
`)
	want(t, deleted, "@@ -1,2 +0,0 @@", "1|0 -first", "2|0 -second")
}

func TestParse_MarksAMissingFinalNewline(t *testing.T) {
	f := parse(t, `diff --git a/x b/x
--- a/x
+++ b/x
@@ -1,2 +1,2 @@
 keep
-old end
\ No newline at end of file
+new end
\ No newline at end of file
`)
	want(t, f,
		"@@ -1,2 +1,2 @@",
		"1|1  keep",
		"2|0 -old end [no newline]",
		"0|2 +new end [no newline]",
	)
}

// Content that looks like diff syntax must not confuse the parser: within a
// hunk, the header's line counts say what is content.
func TestParse_ContentThatLooksLikeDiffSyntax(t *testing.T) {
	f := parse(t, `diff --git a/notes.md b/notes.md
--- a/notes.md
+++ b/notes.md
@@ -1,3 +1,3 @@
--- old heading
+++ new heading
 @@ not a hunk @@
-diff --git a/fake b/fake
+\ a backslash line
`)
	want(t, f,
		"@@ -1,3 +1,3 @@",
		"1|0 --- old heading",
		"0|1 +++ new heading",
		"2|2  @@ not a hunk @@",
		"3|0 -diff --git a/fake b/fake",
		`0|3 +\ a backslash line`,
	)
}

func TestParse_KeepsCarriageReturns(t *testing.T) {
	f := parse(t, "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-dos line\r\n+unix line\n")
	want(t, f, "@@ -1,1 +1,1 @@", "1|0 -dos line\r", "0|1 +unix line")
}

func TestParse_BinaryFiles(t *testing.T) {
	f := parse(t, `diff --git a/logo.png b/logo.png
index 1111111..2222222 100644
Binary files a/logo.png and b/logo.png differ
`)
	want(t, f, "binary")
}

func TestParse_RenameWithoutChanges(t *testing.T) {
	f := parse(t, `diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt
`)
	want(t, f, "note: renamed from old name.txt")
}

func TestParse_RenameWithChangesAndModeChange(t *testing.T) {
	f := parse(t, `diff --git a/run.sh b/bin/run.sh
old mode 100644
new mode 100755
similarity index 90%
rename from run.sh
rename to bin/run.sh
--- a/run.sh
+++ b/bin/run.sh
@@ -1 +1 @@
-echo one
+echo two
`)
	want(t, f,
		"note: mode 100644 → 100755",
		"note: renamed from run.sh",
		"@@ -1,1 +1,1 @@",
		"1|0 -echo one",
		"0|1 +echo two",
	)
}

func TestParse_EmptyInput(t *testing.T) {
	f := parse(t, "")
	if len(f.Hunks) != 0 || f.Binary || len(f.Notes) != 0 {
		t.Errorf("empty input parsed as %+v", f)
	}
}

func TestParse_RejectsATruncatedHunk(t *testing.T) {
	if _, err := diff.Parse([]byte("@@ -1,3 +1,3 @@\n one\n")); err == nil {
		t.Error("want an error for a hunk that ends before its line counts are met")
	}
	if _, err := diff.Parse([]byte("@@ nonsense @@\n")); err == nil {
		t.Error("want an error for a malformed hunk header")
	}
}
