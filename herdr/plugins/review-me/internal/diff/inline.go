package diff

import (
	"unicode"
	"unicode/utf8"
)

// Span is a run of a line's text, text[Start:End], counted in bytes.
type Span struct{ Start, End int }

const (
	// maxInlineCells bounds the table used to compare two lines token by
	// token. Past it, only what the lines share at their start and end is
	// taken as unchanged.
	maxInlineCells = 40_000
	// minShared is the part of the longer line's visible text that must be
	// unchanged for the two lines to count as one edited line.
	minShared = 0.4
)

// token is a word, a run of spaces, or one punctuation character.
type token struct {
	start, end int
	space      bool
}

func tokens(text string) []token {
	const (
		word = iota
		space
		other
	)
	var out []token
	previous := -1
	for i := 0; i < len(text); {
		r, size := utf8.DecodeRuneInString(text[i:])
		class := other
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r), unicode.IsMark(r), r == '_':
			class = word
		case unicode.IsSpace(r):
			class = space
		}
		if class == previous && class != other {
			out[len(out)-1].end = i + size
		} else {
			out = append(out, token{start: i, end: i + size, space: class == space})
		}
		previous = class
		i += size
	}
	return out
}

// Inline compares a removed line with the added line that replaced it, word
// by word, and returns the parts of each that are not in the other. It
// returns nothing at all when the two have too little in common to be one
// line edited: then the whole line is the change, and marking nearly all of
// it would say no more than the line's own colour does.
func Inline(old, new string) (oldSpans, newSpans []Span) {
	a, b := tokens(old), tokens(new)
	same := func(x, y token) bool { return old[x.start:x.end] == new[y.start:y.end] }

	// What both lines begin and end with is unchanged.
	prefix := 0
	for prefix < len(a) && prefix < len(b) && same(a[prefix], b[prefix]) {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && same(a[len(a)-1-suffix], b[len(b)-1-suffix]) {
		suffix++
	}
	midA, midB := a[prefix:len(a)-suffix], b[prefix:len(b)-suffix]

	// In between, the longest run of tokens both have, in order, is unchanged.
	keptA, keptB := make([]bool, len(midA)), make([]bool, len(midB))
	if len(midA)*len(midB) <= maxInlineCells {
		width := len(midB) + 1
		table := make([]int32, (len(midA)+1)*width) // table[i*width+j]: shared tokens of midA[i:] and midB[j:]
		for i := len(midA) - 1; i >= 0; i-- {
			for j := len(midB) - 1; j >= 0; j-- {
				switch {
				case same(midA[i], midB[j]):
					table[i*width+j] = table[(i+1)*width+j+1] + 1
				default:
					table[i*width+j] = max(table[(i+1)*width+j], table[i*width+j+1])
				}
			}
		}
		for i, j := 0, 0; i < len(midA) && j < len(midB); {
			switch {
			case same(midA[i], midB[j]):
				keptA[i], keptB[j] = true, true
				i, j = i+1, j+1
			case table[(i+1)*width+j] >= table[i*width+j+1]:
				i++
			default:
				j++
			}
		}
	}

	shared := visible(a[:prefix], nil) + visible(a[len(a)-suffix:], nil) + visible(midA, keptA)
	if float64(shared) < minShared*float64(max(visible(a, nil), visible(b, nil))) {
		return nil, nil
	}
	return changed(midA, keptA), changed(midB, keptB)
}

// visible is the number of bytes in the tokens that are not spaces. With
// kept given, only the tokens it marks are counted.
func visible(list []token, kept []bool) int {
	n := 0
	for i, t := range list {
		if !t.space && (kept == nil || kept[i]) {
			n += t.end - t.start
		}
	}
	return n
}

// changed turns the tokens that were not kept into spans. Changed tokens
// with nothing but spaces between them make one span: two changed words in a
// row read as one change.
func changed(list []token, kept []bool) []Span {
	var spans []Span
	joins := false // nothing but spaces was kept since the last changed token
	for i, t := range list {
		switch {
		case !kept[i] && joins:
			spans[len(spans)-1].End = t.end
		case !kept[i]:
			spans = append(spans, Span{Start: t.start, End: t.end})
			joins = true
		case !t.space:
			joins = false
		}
	}
	return spans
}
