package review

import (
	"fmt"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

const (
	// maxQuotedLines is how many of a comment's lines are quoted to the agent.
	maxQuotedLines = 10
	// maxQuotedWidth is how much of each quoted line is kept. A minified
	// file is a single line of a megabyte.
	maxQuotedWidth = 300
)

// Where names the lines a comment is about: "line 12", "lines 12-14",
// "removed line 7".
func (c Comment) Where() string {
	what := "line"
	if c.Side == Old {
		what = "removed line"
	}
	if c.Start == c.End {
		return fmt.Sprintf("%s %d", what, c.Start)
	}
	return fmt.Sprintf("%ss %d-%d", what, c.Start, c.End)
}

// Payload is the text handed to the agent for a set of comments: the prefix,
// if there is one, then each comment with the file and lines it is about,
// those lines quoted, and the comment itself.
//
// The text is pasted into the agent's input, and a paste can be ended early
// by a control sequence inside it, after which the rest is typed as keys. So
// every line is cleaned as it is written: the only control character in the
// result is the line break, and the line breaks are only the ones written
// here. Nothing in a file, a file name or a comment can add one.
func Payload(prefix string, comments []Comment) string {
	if len(comments) == 0 {
		return ""
	}
	var b strings.Builder
	line := func(text string) {
		b.WriteString(tty.Clean(text))
		b.WriteByte('\n')
	}
	if strings.TrimSpace(prefix) != "" {
		for _, row := range strings.Split(prefix, "\n") {
			line(row)
		}
		b.WriteByte('\n')
	}
	line(fmt.Sprintf("Review comments (%d)", len(comments)))
	for i, c := range comments {
		b.WriteByte('\n')
		line(fmt.Sprintf("%d. %s, %s", i+1, c.Path, c.Where()))
		for j, quoted := range c.Snippet {
			if j == maxQuotedLines {
				left := len(c.Snippet) - maxQuotedLines
				noun := "lines"
				if left == 1 {
					noun = "line"
				}
				line(fmt.Sprintf("> … %d more %s", left, noun))
				break
			}
			line("> " + tty.Truncate(quoted, maxQuotedWidth))
		}
		for _, row := range strings.Split(c.Text, "\n") {
			line(row)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}
