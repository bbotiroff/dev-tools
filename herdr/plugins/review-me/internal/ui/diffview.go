package ui

import (
	"bytes"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/diff"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/highlight"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/review"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

const (
	// sideBySideMin is the pane width from which the file list and the diff
	// are shown together.
	sideBySideMin = 100
	// splitMin is the width of the diff area from which the "auto" view shows
	// the old and new versions side by side.
	splitMin = 120
	// splitFloor is the width below which a split view is never drawn.
	splitFloor = 40
	// scrollStep is how far one arrow key scrolls a long line.
	scrollStep = 8
)

type viewMode int

const (
	viewAuto viewMode = iota
	viewUnified
	viewSplit
)

const tooLargeForWhole = "Too large to show whole: only the changes are shown."

// fileDiff is one file's changes, loaded and ready to draw.
type fileDiff struct {
	path     string
	patch    []byte // what git printed, kept to tell whether a refresh changed anything
	file     diff.File
	notice   string // shown instead of lines: binary, too large, nothing to show, or an error
	failed   bool
	styled   map[*diff.Line][]tty.Span  // syntax colours, for the lines that have them
	inline   map[*diff.Line][]diff.Span // the words that changed, in lines that were edited
	hunkOf   map[*diff.Line]int
	pairs    [][]diff.Row // each hunk laid out side by side, worked out once
	numWidth int          // columns needed for the largest line number
	maxWidth int          // columns of the longest line, the limit for sideways scrolling
	// oneSided is true when the file has no old version or no new one: it was
	// added or deleted whole. Such a diff has nothing to put side by side.
	oneSided bool
}

// loadDiff fetches, parses and colours the diff of one changed file. previous
// is that entry's diff from before a refresh, if there was one: when git
// prints the same thing again it is returned as it is, so that a refresh
// costs one git call and no parsing or colouring.
func loadDiff(src Source, scope git.Scope, change git.Change, previous *fileDiff) *fileDiff {
	d := &fileDiff{
		path:   change.Path,
		styled: map[*diff.Line][]tty.Span{}, inline: map[*diff.Line][]diff.Span{}, hunkOf: map[*diff.Line]int{},
		numWidth: 1,
	}
	// The whole file, with its changes in their places. A file too large for
	// that is shown by its changes alone, and says so.
	patch, err := src.WholeDiff(scope, change)
	partial := false
	if errors.Is(err, git.ErrTooLarge) {
		patch, err = src.Diff(scope, change)
		partial = err == nil
	}
	if err == nil && previous != nil && !previous.failed && previous.patch != nil && bytes.Equal(previous.patch, patch) {
		return previous
	}
	d.patch = append([]byte{}, patch...)
	switch {
	case errors.Is(err, git.ErrTooLarge):
		d.notice = "This file is too large to show."
		return d
	case err != nil:
		d.notice, d.failed = err.Error(), true
		return d
	}
	if d.file, err = diff.Parse(patch); err != nil {
		d.notice, d.failed = "This diff could not be read: "+err.Error(), true
		return d
	}
	switch {
	case d.file.Binary:
		d.notice = "Binary file."
	case len(d.file.Hunks) == 0 && len(d.file.Notes) == 0:
		d.notice = "Nothing to show: the file is empty or its content did not change."
	}
	if partial {
		d.file.Notes = append([]string{tooLargeForWhole}, d.file.Notes...)
	}

	oldName := change.OldPath
	if oldName == "" {
		oldName = change.Path
	}
	largest := 0
	hasOld, hasNew := false, false
	colours := highlight.NewBudget() // one time limit for the whole file
	for h := range d.file.Hunks {
		lines := d.file.Hunks[h].Lines
		// Each side is coloured as one block: the new version's lines
		// together, and the old version's lines together.
		var newSide, oldSide []*diff.Line
		for i := range lines {
			line := &lines[i]
			d.hunkOf[line] = h
			d.maxWidth = max(d.maxWidth, tty.Width(line.Text))
			largest = max(largest, line.Old, line.New)
			hasOld = hasOld || line.Kind != diff.Added
			hasNew = hasNew || line.Kind != diff.Removed
			if line.Kind == diff.Removed {
				oldSide = append(oldSide, line)
			} else {
				newSide = append(newSide, line)
			}
		}
		d.colour(colours, change.Path, newSide)
		d.colour(colours, oldName, oldSide)
		// A removed line and the added line beside it are one line edited:
		// find the words that changed in it.
		d.pairs = append(d.pairs, diff.Pair(d.file.Hunks[h]))
		for _, pair := range d.pairs[h] {
			if pair.Left == nil || pair.Right == nil || pair.Left == pair.Right {
				continue
			}
			if was, now := diff.Inline(pair.Left.Text, pair.Right.Text); was != nil || now != nil {
				d.inline[pair.Left], d.inline[pair.Right] = was, now
			}
		}
	}
	d.numWidth = len(strconv.Itoa(largest))
	d.oneSided = !(hasOld && hasNew)
	return d
}

// gutter is the width of what the unified view draws in front of a line's
// text: its line numbers and its sign.
func (d *fileDiff) gutter() int {
	if d.oneSided {
		return d.numWidth + 2
	}
	return 2*d.numWidth + 3
}

func (d *fileDiff) colour(budget *highlight.Budget, name string, lines []*diff.Line) {
	texts := make([]string, len(lines))
	for i, line := range lines {
		texts[i] = line.Text
	}
	if styled, ok := budget.Lines(name, texts); ok {
		for i, line := range lines {
			d.styled[line] = styled[i]
		}
	}
}

// position is where a line sits in its file, used to find the same line
// again after the diff has been reloaded.
type position struct{ old, new int }

func positionOf(line *diff.Line) position {
	if line == nil {
		return position{}
	}
	return position{old: line.Old, new: line.New}
}

// lineAt returns the line at a remembered position, or else the first line
// that changed, or else the first line.
func (d *fileDiff) lineAt(pos position) *diff.Line {
	var first, firstChange *diff.Line
	for h := range d.file.Hunks {
		lines := d.file.Hunks[h].Lines
		for i := range lines {
			line := &lines[i]
			if first == nil {
				first = line
			}
			if firstChange == nil && line.Kind != diff.Context {
				firstChange = line
			}
			switch {
			case pos.new > 0 && line.New == pos.new:
				return line
			case pos.new == 0 && pos.old > 0 && line.Kind == diff.Removed && line.Old == pos.old:
				return line
			}
		}
	}
	if firstChange != nil {
		return firstChange
	}
	return first
}

type rowKind int

const (
	rowNote    rowKind = iota // a remark about the file or a line, not selectable
	rowHunk                   // a hunk header
	rowLine                   // a line of the diff, or a pair of them in the split view
	rowComment                // one row of a comment
)

// viewRow is one row of the diff as drawn. In the unified view a line row
// carries its line on one side only; in the split view it may carry both.
type viewRow struct {
	kind        rowKind
	text        string
	style       tty.Style // for comment rows
	hunk        int
	left, right *diff.Line
}

// line is the line a row stands for when it is selected: the new version's
// line where there is one.
func (r viewRow) line() *diff.Line {
	if r.right != nil {
		return r.right
	}
	return r.left
}

func (r viewRow) has(line *diff.Line) bool {
	return line != nil && (r.left == line || r.right == line)
}

const noNewlineNote = `\ No newline at end of file`

// rows lays the diff out for the unified or the split view, with each comment
// under the last line it is about. A comment whose lines are no longer in the
// diff is kept, at the top.
func (d *fileDiff) rows(split bool, width int, comments []review.Comment) []viewRow {
	var rows []viewRow
	for _, note := range d.file.Notes {
		rows = append(rows, viewRow{kind: rowNote, text: note})
	}
	for _, c := range comments {
		if !d.placed(c) {
			rows = append(rows, d.commentRows(c, width, 0)...)
		}
	}
	for h, hunk := range d.file.Hunks {
		// A header marks where lines are left out: above every hunk but a
		// first one that starts at the top of the file. A whole file has none.
		if h > 0 || hunk.OldStart > 1 || hunk.NewStart > 1 {
			header := fmt.Sprintf("@@ -%d,%d +%d,%d @@", hunk.OldStart, hunk.OldLines, hunk.NewStart, hunk.NewLines)
			if hunk.Section != "" {
				header += " " + hunk.Section
			}
			rows = append(rows, viewRow{kind: rowHunk, text: header, hunk: h})
		}
		add := func(row viewRow) {
			rows = append(rows, row)
			if (row.left != nil && row.left.NoNewline) || (row.right != nil && row.right.NoNewline) {
				rows = append(rows, viewRow{kind: rowNote, text: noNewlineNote, hunk: h})
			}
			for _, c := range comments {
				if endsAt(c, row.left) || endsAt(c, row.right) {
					rows = append(rows, d.commentRows(c, width, h)...)
				}
			}
		}
		if split {
			for _, pair := range d.pairs[h] {
				add(viewRow{kind: rowLine, hunk: h, left: pair.Left, right: pair.Right})
			}
			continue
		}
		for i := range hunk.Lines {
			line := &hunk.Lines[i]
			if line.Kind == diff.Removed {
				add(viewRow{kind: rowLine, hunk: h, left: line})
			} else {
				add(viewRow{kind: rowLine, hunk: h, right: line})
			}
		}
	}
	return rows
}

// covers reports whether a comment's range includes a line. A comment on the
// old side is about removed lines; any other comment is about lines of the
// new version.
func covers(c review.Comment, line *diff.Line) bool {
	if line == nil {
		return false
	}
	if c.Side == review.Old {
		return line.Kind == diff.Removed && line.Old >= c.Start && line.Old <= c.End
	}
	return line.Kind != diff.Removed && line.New >= c.Start && line.New <= c.End
}

// endsAt reports whether a line is the last one of a comment's range.
func endsAt(c review.Comment, line *diff.Line) bool {
	if !covers(c, line) {
		return false
	}
	if c.Side == review.Old {
		return line.Old == c.End
	}
	return line.New == c.End
}

// signed is a line as it is kept in a comment: its diff sign, then its text.
func signed(line *diff.Line) string {
	mark, _ := sign(line.Kind)
	return mark + line.Text
}

// placed reports whether the last line of a comment's range is in the diff.
func (d *fileDiff) placed(c review.Comment) bool {
	for line := range d.hunkOf {
		if endsAt(c, line) {
			return true
		}
	}
	return false
}

// outdated reports whether the lines a comment was written about have
// changed since: the text of the lines of its side in its range is compared
// with what was kept when it was written. Only the text counts. The same
// line is an added line in one scope and plain context in another, and that
// is not a change to it.
func (d *fileDiff) outdated(c review.Comment) bool {
	var now []string
	for h := range d.file.Hunks {
		lines := d.file.Hunks[h].Lines
		for i := range lines {
			if covers(c, &lines[i]) {
				now = append(now, lines[i].Text)
			}
		}
	}
	var then []string
	for _, kept := range c.Snippet {
		if kept == "" {
			continue
		}
		if removed := kept[0] == '-'; removed == (c.Side == review.Old) {
			then = append(then, kept[1:])
		}
	}
	return !slices.Equal(now, then)
}

// lineLabel names the lines a comment is about: "line 12", "lines 12-14",
// "removed line 7".
func lineLabel(c review.Comment) string {
	what := "line"
	if c.Side == review.Old {
		what = "removed line"
	}
	if c.Start == c.End {
		return fmt.Sprintf("%s %d", what, c.Start)
	}
	return fmt.Sprintf("%ss %d-%d", what, c.Start, c.End)
}

// commentRows lays one comment out: a heading, then its text, wrapped.
func (d *fileDiff) commentRows(c review.Comment, width, hunk int) []viewRow {
	heading, headingStyle, textStyle := "▎ "+lineLabel(c), commentMeta, commentStyle
	switch {
	case d.outdated(c):
		heading, headingStyle = heading+" · outdated", commentWarn
	case c.Sent:
		heading, textStyle = heading+" · sent", commentSent
	}
	rows := []viewRow{{kind: rowComment, text: heading, style: headingStyle, hunk: hunk}}
	for _, paragraph := range strings.Split(c.Text, "\n") {
		for _, text := range tty.Wrap(paragraph, width-3) {
			rows = append(rows, viewRow{kind: rowComment, text: "▎ " + text, style: textStyle, hunk: hunk})
		}
	}
	return rows
}

// rowIndex finds the row showing a line, or -1.
func rowIndex(rows []viewRow, line *diff.Line) int {
	for i, row := range rows {
		if row.kind == rowLine && row.has(line) {
			return i
		}
	}
	return -1
}

// stepLines moves from a row by a number of line rows, skipping headers and
// notes, and stops at the first or last line.
func stepLines(rows []viewRow, from, by int) int {
	direction := 1
	if by < 0 {
		direction, by = -1, -by
	}
	at := from
	for i := from + direction; i >= 0 && i < len(rows) && by > 0; i += direction {
		if rows[i].kind == rowLine {
			at = i
			by--
		}
	}
	return at
}

// changed reports whether a row shows a line that was added or removed.
func (r viewRow) changed() bool {
	return r.kind == rowLine &&
		((r.left != nil && r.left.Kind != diff.Context) || (r.right != nil && r.right.Kind != diff.Context))
}

// startsChange reports whether a row is the first of a change: a run of
// added and removed lines, ended by an unchanged line or a hunk's end.
func startsChange(rows []viewRow, i int) bool {
	if !rows[i].changed() {
		return false
	}
	for j := i - 1; j >= 0; j-- {
		if rows[j].kind == rowLine {
			return !rows[j].changed() || rows[j].hunk != rows[i].hunk
		}
	}
	return true
}

// nextChange finds the first row of the next change below a row, or -1.
func nextChange(rows []viewRow, from int) int {
	for i := from + 1; i < len(rows); i++ {
		if startsChange(rows, i) {
			return i
		}
	}
	return -1
}

// previousChange finds the first row of the nearest change above a row: the
// top of the change the row is in, or from its top the change before. -1 if
// there is none.
func previousChange(rows []viewRow, from int) int {
	for i := from - 1; i >= 0; i-- {
		if startsChange(rows, i) {
			return i
		}
	}
	return -1
}

func number(n, width int) string {
	if n == 0 {
		return strings.Repeat(" ", width)
	}
	return fmt.Sprintf("%*d", width, n)
}

// tint is the background of a line of the given kind.
func tint(kind diff.Kind, cursor bool) tty.Color {
	switch {
	case kind == diff.Added && cursor:
		return bgAddedCursor
	case kind == diff.Added:
		return BgAdded
	case kind == diff.Removed && cursor:
		return bgRemovedCursor
	case kind == diff.Removed:
		return BgRemoved
	case cursor:
		return BgCursor
	}
	return tty.Color{}
}

// code returns a line's text in its syntax colours on the given background,
// scrolled sideways and cut or padded to width. In a line that was edited,
// the words that changed are on a stronger background than the rest.
func (d *fileDiff) code(line *diff.Line, background tty.Color, offset, width int) []tty.Span {
	spans := d.styled[line]
	if spans == nil {
		spans = []tty.Span{{Text: line.Text}}
	}
	strong := BgAddedStrong
	if line.Kind == diff.Removed {
		strong = BgRemovedStrong
	}
	out := tty.Line{Fill: tty.Style{BG: background}}
	marks := d.inline[line] // byte ranges of line.Text, in order
	at := 0                 // bytes of the line's text before what is left of this span
	for _, span := range spans {
		for text := span.Text; text != ""; {
			for len(marks) > 0 && marks[0].End <= at {
				marks = marks[1:]
			}
			// The piece runs to the next edge of a mark, or to the span's end.
			size, colour := len(text), background
			switch {
			case len(marks) > 0 && marks[0].Start > at:
				size = min(size, marks[0].Start-at)
			case len(marks) > 0:
				size, colour = min(size, marks[0].End-at), strong
			}
			piece := span
			piece.Text, piece.Style.BG = text[:size], colour
			out.Spans = append(out.Spans, piece)
			text, at = text[size:], at+size
		}
	}
	return out.Window(offset).Fit(width)
}

func sign(kind diff.Kind) (string, tty.Style) {
	switch kind {
	case diff.Added:
		return "+", addedSign
	case diff.Removed:
		return "-", removedSign
	}
	return " ", tty.Style{}
}

// unifiedRow draws one line with its line numbers in front: the old and the
// new one, or the only one there is when the file was added or deleted whole.
// A highlighted row is the cursor's, or part of the selection.
func (d *fileDiff) unifiedRow(row viewRow, cursor bool, offset, width int) tty.Line {
	line := row.line()
	background := tint(line.Kind, cursor)
	gutter := gutterStyle
	if cursor {
		gutter = cursorGutter
	}
	mark, markStyle := sign(line.Kind)
	markStyle.BG = background
	numbers := number(line.Old, d.numWidth) + " " + number(line.New, d.numWidth) + " "
	if d.oneSided {
		numbers = number(max(line.Old, line.New), d.numWidth) + " "
	}
	spans := []tty.Span{
		{Text: numbers, Style: gutter},
		{Text: mark, Style: markStyle},
	}
	spans = append(spans, d.code(line, background, offset, width-d.gutter())...)
	return tty.Line{Spans: spans}
}

// halfCell draws one side of a split row: its line number, sign and code.
func (d *fileDiff) halfCell(line *diff.Line, old, cursor bool, offset, width int) []tty.Span {
	if line == nil {
		return tty.Line{Fill: emptyCell}.Fit(width)
	}
	kind, n := line.Kind, line.New
	if old {
		n = line.Old
	}
	background := tint(kind, cursor)
	gutter := gutterStyle
	if cursor {
		gutter = cursorGutter
	}
	mark, markStyle := sign(kind)
	markStyle.BG = background
	spans := []tty.Span{
		{Text: number(n, d.numWidth) + " ", Style: gutter},
		{Text: mark, Style: markStyle},
	}
	return tty.Line{Spans: append(spans, d.code(line, background, offset, width-d.numWidth-2)...)}.Fit(width)
}

// splitRow draws the old version on the left and the new one on the right.
func (d *fileDiff) splitRow(row viewRow, cursor bool, offset, width int) tty.Line {
	leftWidth := (width - 1) / 2
	spans := d.halfCell(row.left, true, cursor, offset, leftWidth)
	spans = append(spans, tty.Span{Text: "│", Style: dividerStyle})
	spans = append(spans, d.halfCell(row.right, false, cursor, offset, width-1-leftWidth)...)
	return tty.Line{Spans: spans}
}
