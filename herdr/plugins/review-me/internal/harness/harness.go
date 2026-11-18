// Package harness runs the agent program you picked to write a commit
// message: Claude Code or Codex, found on your PATH. Besides internal/git it
// is the only package that runs a program, and it runs only the ones listed
// here, with fixed arguments, never through a shell.
//
// A program is run only after C and y in the review pane. It gets the
// request on its standard input and nothing else from the plugin: no tools,
// an empty working folder outside the repository, and an environment without
// Herdr's or git's variables. What it does with the request is its own
// business: it sends it to its provider, which is said where you pick it.
package harness

import "os/exec"

// Program is an agent program that can write a commit message.
type Program struct {
	Name     string // the command, "claude"
	Title    string // what it is called, "Claude Code"
	Provider string // where it sends what it is given, "Anthropic"
	Path     string // where it was found on PATH
}

// Request is what a program is given to write a commit message from.
type Request struct {
	Text  string // the fixed instructions, then the staged changes
	Lines int    // how many lines the whole staged diff has
	Cut   bool   // the diff was too long, and only its start is in Text
}

// known is every program the plugin may run, in the order they are offered.
var known = []Program{
	{Name: "claude", Title: "Claude Code", Provider: "Anthropic"},
	{Name: "codex", Title: "Codex", Provider: "OpenAI"},
}

// Names lists the programs the plugin may run, in the order they are offered.
func Names() []string {
	names := make([]string, len(known))
	for i, p := range known {
		names[i] = p.Name
	}
	return names
}

// Find returns the programs that are installed: on PATH and runnable. Claude
// Code comes first when both are.
func Find() []Program {
	var found []Program
	for _, p := range known {
		if path, err := exec.LookPath(p.Name); err == nil {
			p.Path = path
			found = append(found, p)
		}
	}
	return found
}
