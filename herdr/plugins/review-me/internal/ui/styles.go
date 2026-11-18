package ui

import "github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"

// The colours assume a dark terminal background.
var (
	headerStyle  = tty.Style{Reverse: true, Bold: true}
	activeTab    = tty.Style{Bold: true, Underline: true}
	idleTab      = tty.Style{Faint: true}
	footerStyle  = tty.Style{Faint: true}
	cursorStyle  = tty.Style{Reverse: true}
	restingStyle = tty.Style{Bold: true, Underline: true} // the selected file while the diff has the keys
	titleStyle   = tty.Style{Bold: true}
	noticeStyle  = tty.Style{Faint: true}
	errorStyle   = tty.Style{FG: tty.RGB(0xf7, 0x76, 0x8e)}
	dividerStyle = tty.Style{Faint: true}
	folderStyle  = tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7), Bold: true}
	sectionStyle = tty.Style{Bold: true, Faint: true} // "Staged (2)", "Changes (3)"

	hunkStyle    = tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7), Faint: true}
	gutterStyle  = tty.Style{Faint: true}
	cursorGutter = tty.Style{Reverse: true, Bold: true}
	addedSign    = tty.Style{FG: tty.RGB(0x9e, 0xce, 0x6a), Bold: true}
	removedSign  = tty.Style{FG: tty.RGB(0xf7, 0x76, 0x8e), Bold: true}
	emptyCell    = tty.Style{}

	bgPanel      = tty.RGB(0x24, 0x28, 0x3b)
	editorTitle  = tty.Style{BG: bgPanel, Bold: true}
	editorText   = tty.Style{BG: bgPanel}
	editorCursor = tty.Style{Reverse: true}

	commentStyle = tty.Style{BG: bgPanel}
	commentMeta  = tty.Style{BG: bgPanel, Faint: true}
	commentWarn  = tty.Style{BG: bgPanel, FG: tty.RGB(0xe0, 0xaf, 0x68)}
	commentSent  = tty.Style{BG: bgPanel, Faint: true}
	badgeStyle   = tty.Style{FG: tty.RGB(0xbb, 0x9a, 0xf7), Bold: true}
	selectGutter = tty.Style{Reverse: true}
	flashStyle   = tty.Style{FG: tty.RGB(0xe0, 0xaf, 0x68)}
	WarnStyle    = tty.Style{FG: tty.RGB(0xe0, 0xaf, 0x68), Bold: true} // a warning inside a box

	BgAdded         = tty.RGB(0x1c, 0x36, 0x29)
	BgRemoved       = tty.RGB(0x40, 0x20, 0x28)
	BgCursor        = tty.RGB(0x2f, 0x35, 0x4f)
	bgAddedCursor   = tty.RGB(0x2a, 0x52, 0x3c)
	bgRemovedCursor = tty.RGB(0x60, 0x2c, 0x38)
	// The words that changed inside an edited line. Stronger than the cursor's
	// tints, so they still show on the row the cursor is on.
	BgAddedStrong   = tty.RGB(0x2f, 0x7a, 0x4b)
	BgRemovedStrong = tty.RGB(0x8f, 0x33, 0x45)
)

// statusLetter is the letter the file list shows for a change. git tells a
// new file it tracks (A) from one it does not track yet (?). To someone
// reading an agent's changes both are a new file, the other scopes already
// call it A, and a "?" reads like something is missing. Only the letter is
// changed here: the change itself keeps the status git gave it.
func statusLetter(status byte) string {
	if status == '?' {
		return "A"
	}
	return string(status)
}

// StatusStyle colours the one-letter status in the file list.
func StatusStyle(status byte) tty.Style {
	switch status {
	case 'A', '?':
		return tty.Style{FG: tty.RGB(0x9e, 0xce, 0x6a)} // green
	case 'M', 'T':
		return tty.Style{FG: tty.RGB(0xe0, 0xaf, 0x68)} // yellow
	case 'D':
		return tty.Style{FG: tty.RGB(0xf7, 0x76, 0x8e)} // red
	case 'R', 'C':
		return tty.Style{FG: tty.RGB(0x7a, 0xa2, 0xf7)} // blue
	case 'U':
		return tty.Style{FG: tty.RGB(0xbb, 0x9a, 0xf7), Bold: true} // magenta: unmerged
	default:
		return tty.Style{Faint: true} // a status this list does not know
	}
}
