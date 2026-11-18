package app

import (
	"path/filepath"
	"strings"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// ProcessAPI is the part of the Herdr client that watching a commit uses.
type ProcessAPI interface {
	PaneProcesses(paneID string) ([]herdr.Process, error)
}

// Programs says what runs in the review pane while a commit is made. The pane
// starts git without a process group of its own, so git, your hooks and what
// they start are all in the pane's foreground group, which is what Herdr
// lists. Only the review pane itself is ever asked about.
type Programs struct {
	API    ProcessAPI
	PaneID string // the review pane
	Self   int    // this process, which is in that group too
	// Binary is the path of this program. Go starts git by copying this
	// process, and for an instant the copy is still this program, which
	// Herdr can list, at times with no argv.
	Binary string
}

// Running lists the processes in the review pane, except the pane's own and
// any copy of it.
func (p Programs) Running() ([]herdr.Process, error) {
	processes, err := p.API.PaneProcesses(p.PaneID)
	if err != nil {
		return nil, err
	}
	var running []herdr.Process
	for _, process := range processes {
		if process.PID != p.Self && !p.isThisProgram(process) {
			running = append(running, process)
		}
	}
	return running, nil
}

// isThisProgram reports whether a process runs a program of this one's name:
// by its argv, else the first word of its command line, else its name.
func (p Programs) isThisProgram(process herdr.Process) bool {
	if p.Binary == "" {
		return false
	}
	first := process.Name
	switch {
	case len(process.Argv) > 0:
		first = process.Argv[0]
	case process.Argv0 != "":
		first, _, _ = strings.Cut(process.Argv0, " ")
	}
	return filepath.Base(first) == filepath.Base(p.Binary)
}
