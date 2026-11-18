// Package diff parses the unified diff git prints for one file into hunks and
// numbered lines, and pairs removed with added lines for a side-by-side view.
package diff

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Kind says what a line is relative to the old and new versions of the file.
type Kind int

const (
	Context Kind = iota // in both versions
	Added               // only in the new version
	Removed             // only in the old version
)

// Line is one line of a hunk.
type Line struct {
	Kind      Kind
	Old       int    // line number in the old version; 0 for an added line
	New       int    // line number in the new version; 0 for a removed line
	Text      string // without the leading sign and without the line break
	NoNewline bool   // the file ends after this line with no line break
}

// Hunk is one changed region with its surrounding context.
type Hunk struct {
	OldStart, OldLines int
	NewStart, NewLines int
	Section            string // what git prints after the header, usually the enclosing function
	Lines              []Line
}

// File is everything a diff says about one file.
type File struct {
	Hunks  []Hunk
	Binary bool
	Notes  []string // facts from the header worth showing: a rename, a mode change
}

var hunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$`)

// Parse reads the diff of a single file as printed by git diff.
func Parse(patch []byte) (File, error) {
	var file File
	lines := strings.Split(string(patch), "\n")
	if n := len(lines); n > 0 && lines[n-1] == "" {
		lines = lines[:n-1] // the text ends with a line break
	}
	oldMode := ""
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		switch {
		case strings.HasPrefix(line, "@@ "):
			hunk, next, err := parseHunk(lines, i)
			if err != nil {
				return File{}, err
			}
			file.Hunks = append(file.Hunks, hunk)
			i = next - 1
		case strings.HasPrefix(line, "Binary files "), line == "GIT binary patch":
			file.Binary = true
		case strings.HasPrefix(line, "old mode "):
			oldMode = strings.TrimPrefix(line, "old mode ")
		case strings.HasPrefix(line, "new mode ") && oldMode != "":
			file.Notes = append(file.Notes, "mode "+oldMode+" → "+strings.TrimPrefix(line, "new mode "))
		case strings.HasPrefix(line, "rename from "):
			file.Notes = append(file.Notes, "renamed from "+strings.TrimPrefix(line, "rename from "))
		}
	}
	return file, nil
}

// parseHunk reads the hunk whose header is lines[at] and returns the index of
// the first line after it. The header's line counts decide where the hunk
// ends, so content that looks like diff syntax is read as content.
func parseHunk(lines []string, at int) (Hunk, int, error) {
	match := hunkHeader.FindStringSubmatch(lines[at])
	if match == nil {
		return Hunk{}, 0, fmt.Errorf("malformed hunk header: %q", lines[at])
	}
	number := func(s string, missing int) int {
		if s == "" {
			return missing
		}
		n, _ := strconv.Atoi(s)
		return n
	}
	hunk := Hunk{
		OldStart: number(match[1], 0), OldLines: number(match[2], 1),
		NewStart: number(match[3], 0), NewLines: number(match[4], 1),
		Section: strings.TrimSpace(match[5]),
	}
	oldNo, newNo := hunk.OldStart, hunk.NewStart
	oldLeft, newLeft := hunk.OldLines, hunk.NewLines

	next := at + 1
	for oldLeft > 0 || newLeft > 0 {
		if next >= len(lines) {
			return Hunk{}, 0, errors.New("the diff ends in the middle of a hunk")
		}
		text := lines[next]
		next++
		sign := byte(' ') // a blank context line may have lost its leading space
		if text != "" {
			sign, text = text[0], text[1:]
		}
		switch {
		case sign == ' ' && oldLeft > 0 && newLeft > 0:
			hunk.Lines = append(hunk.Lines, Line{Kind: Context, Old: oldNo, New: newNo, Text: text})
			oldNo, newNo, oldLeft, newLeft = oldNo+1, newNo+1, oldLeft-1, newLeft-1
		case sign == '-' && oldLeft > 0:
			hunk.Lines = append(hunk.Lines, Line{Kind: Removed, Old: oldNo, Text: text})
			oldNo, oldLeft = oldNo+1, oldLeft-1
		case sign == '+' && newLeft > 0:
			hunk.Lines = append(hunk.Lines, Line{Kind: Added, New: newNo, Text: text})
			newNo, newLeft = newNo+1, newLeft-1
		case sign == '\\' && len(hunk.Lines) > 0:
			hunk.Lines[len(hunk.Lines)-1].NoNewline = true // "\ No newline at end of file"
		default:
			return Hunk{}, 0, fmt.Errorf("unexpected line in a hunk: %q", lines[next-1])
		}
	}
	if next < len(lines) && strings.HasPrefix(lines[next], `\`) && len(hunk.Lines) > 0 {
		hunk.Lines[len(hunk.Lines)-1].NoNewline = true
		next++
	}
	return hunk, next, nil
}

// Row is one row of a side-by-side view. A nil side is an empty cell.
type Row struct {
	Left  *Line // the old version
	Right *Line // the new version
}

const (
	// maxPairCells is the most comparisons, removed line against added line,
	// made for one block of changed lines. A larger block is paired by
	// position alone.
	maxPairCells = 900
	// minAlike is how much of the longer of two lines must be the same for
	// them to count as one line, before and after an edit.
	minAlike = 0.5
)

// Pair lays a hunk out side by side: context on both sides, and each block
// of removed lines beside the added lines that replace it. In a block, a
// removed line goes beside the added line that is it, edited, as an editor's
// diff shows it; what is left between such pairs is paired in order. The
// rows point at the hunk's own lines.
func Pair(h Hunk) []Row {
	var rows []Row
	for i := 0; i < len(h.Lines); {
		if h.Lines[i].Kind == Context {
			rows = append(rows, Row{Left: &h.Lines[i], Right: &h.Lines[i]})
			i++
			continue
		}
		removed := i
		for i < len(h.Lines) && h.Lines[i].Kind == Removed {
			i++
		}
		added := i
		for i < len(h.Lines) && h.Lines[i].Kind == Added {
			i++
		}
		rows = appendBlock(rows, h.Lines[removed:added], h.Lines[added:i])
	}
	return rows
}

// appendBlock adds the rows of one block: removed lines, and the added lines
// that follow them.
func appendBlock(rows []Row, removed, added []Line) []Row {
	l, r := 0, 0
	// inOrder pairs what is left before a matched pair, or at the end.
	inOrder := func(toLeft, toRight int) {
		for l < toLeft || r < toRight {
			var row Row
			if l < toLeft {
				row.Left = &removed[l]
				l++
			}
			if r < toRight {
				row.Right = &added[r]
				r++
			}
			rows = append(rows, row)
		}
	}
	for i, j := range matchLines(removed, added) {
		if j < 0 {
			continue
		}
		inOrder(i, j)
		rows = append(rows, Row{Left: &removed[i], Right: &added[j]})
		l, r = i+1, j+1
	}
	inOrder(len(removed), len(added))
	return rows
}

// matchLines finds, for each removed line, the added line that is the same
// line after an edit, or -1. Matches never cross each other, and of all the
// ways to choose them the one with the most likeness in total is taken.
func matchLines(removed, added []Line) []int {
	match := make([]int, len(removed))
	for i := range match {
		match[i] = -1
	}
	n, m := len(removed), len(added)
	if n == 0 || m == 0 || n*m > maxPairCells {
		return match
	}
	width := m + 1
	best := make([]float64, (n+1)*width) // best[i*width+j]: the most likeness removed[i:] and added[j:] can pair up
	like := make([]float64, n*m)         // likeness of removed[i] and added[j], when it is enough to pair them
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			total := max(best[(i+1)*width+j], best[i*width+j+1])
			if s := alike(removed[i].Text, added[j].Text); s >= minAlike {
				like[i*m+j] = s
				total = max(total, s+best[(i+1)*width+j+1])
			}
			best[i*width+j] = total
		}
	}
	for i, j := 0, 0; i < n && j < m; {
		switch s := like[i*m+j]; {
		case s > 0 && best[i*width+j] == s+best[(i+1)*width+j+1]:
			match[i] = j
			i, j = i+1, j+1
		case best[i*width+j] == best[(i+1)*width+j]:
			i++
		default:
			j++
		}
	}
	return match
}

// alike says how much two lines have in common, from 0 to 1: the part of the
// longer one that both begin and end with, indentation aside. It is a quick
// measure, made once for every removed and added line of a block; Inline
// compares the pairs it settles on word by word. An empty line is like no
// other line: it would match every other empty line.
func alike(old, new string) float64 {
	a, b := strings.TrimSpace(old), strings.TrimSpace(new)
	if a == "" || b == "" {
		return 0
	}
	shorter := min(len(a), len(b))
	prefix := 0
	for prefix < shorter && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < shorter-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}
	return float64(prefix+suffix) / float64(max(len(a), len(b)))
}
