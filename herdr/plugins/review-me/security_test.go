package main

// Guard tests for the plugin's security rules.
//
// What they are: tripwires. They make it hard to break a rule by accident, or
// by a change that looks innocent in review, without a test turning red. Two
// of the rules are also enforced where the code runs, which no source check
// can replace: internal/git refuses any git command not on its list, and
// internal/herdr refuses any request not on its list.
//
// What they are not: a sandbox. A determined author can defeat any check
// that reads source code. They narrow what has to be read with care to a few
// small files, named below.
//
//   - No network package is linked, on any supported platform.
//   - Only internal/git and internal/harness may run programs, and the
//     programs are exactly git and the documented agent programs; no
//     dependency may run any.
//   - No cgo, no unsafe, no dot-imports: the ways around the checks below.
//     The cgo runtime is not linked, and the Makefile builds with cgo off.
//   - The syscall package is used only for a fixed list of names, in four
//     packages; a socket is opened only in internal/herdr, and only AF_UNIX.
//   - The manifest declares exactly what the README says it does.
//   - The requests sent to Herdr are exactly the documented nine.
//   - No file of the plugin contains a character that cannot be seen.
//   - Code under test/ is test code, and the plugin never imports it.

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/BurntSushi/toml"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/harness"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

const (
	modulePath     = "github.com/bbotiroff/dev-tools/herdr/plugins/review-me"
	gitPackage     = modulePath + "/internal/git"
	harnessPackage = modulePath + "/internal/harness"
	binary         = "./bin/review-me"
)

// Platforms the manifest declares; the dependency graph differs per OS.
var targets = []string{"darwin", "linux"}

// pluginPackages are the packages built into the plugin: the main package and
// everything under internal/. The tests and their helpers live under test/,
// which is never built into it (see TestSecurity_TestCodeIsNeverPartOfThePlugin).
var pluginPackages = []string{".", "./internal/..."}

func isNetworkPackage(path string) bool {
	for _, root := range []string{"net", "crypto/tls", "golang.org/x/net"} {
		if path == root || strings.HasPrefix(path, root+"/") {
			return true
		}
	}
	return false
}

// goList runs `go list` for one GOOS and returns its non-empty output lines.
func goList(t *testing.T, goos string, args ...string) []string {
	t.Helper()
	cmd := exec.Command("go", append([]string{"list"}, args...)...)
	cmd.Env = append(os.Environ(), "GOOS="+goos)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("GOOS=%s go list %v: %v\n%s", goos, args, err, out)
	}
	var lines []string
	for _, line := range strings.Split(string(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

func TestSecurity_NoNetworkPackagesLinked(t *testing.T) {
	for _, goos := range targets {
		pkgs := goList(t, goos, append([]string{"-deps"}, pluginPackages...)...)
		if len(pkgs) == 0 {
			t.Fatalf("GOOS=%s: go list returned no packages", goos)
		}
		for _, pkg := range pkgs {
			if isNetworkPackage(pkg) {
				t.Errorf("GOOS=%s: network package %q is linked into the plugin", goos, pkg)
			}
		}
	}
}

// cgo lets Go call C, and C can do anything. Nothing here needs it: the
// Makefile builds with CGO_ENABLED=0, and this fails if any package that
// contains C code is ever linked, whether ours or a dependency's.
func TestSecurity_CgoRuntimeIsNotLinked(t *testing.T) {
	for _, goos := range targets {
		for _, pkg := range goList(t, goos, append([]string{"-deps"}, pluginPackages...)...) {
			if pkg == "runtime/cgo" || pkg == "C" {
				t.Errorf("GOOS=%s: %q is linked into the plugin", goos, pkg)
			}
		}
	}
	makefile, err := os.ReadFile("Makefile")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`(?m)^export CGO_ENABLED := 0$`).Match(makefile) {
		t.Error("the Makefile must build with CGO_ENABLED=0")
	}
}

// imports returns, for every package that is not part of the standard
// library, the packages it imports.
func imports(t *testing.T, goos string) map[string][]string {
	t.Helper()
	const format = `{{if not .Standard}}{{.ImportPath}} {{join .Imports " "}}{{end}}`
	out := map[string][]string{}
	for _, line := range goList(t, goos, append([]string{"-deps", "-f", format}, pluginPackages...)...) {
		fields := strings.Fields(line)
		out[fields[0]] = fields[1:]
	}
	return out
}

func TestSecurity_OnlyGitAndHarnessPackagesImportExec(t *testing.T) {
	for _, goos := range targets {
		for pkg, imported := range imports(t, goos) {
			for _, imp := range imported {
				if imp == "os/exec" && pkg != gitPackage && pkg != harnessPackage {
					t.Errorf("GOOS=%s: %q imports os/exec; only %s and %s may run programs", goos, pkg, gitPackage, harnessPackage)
				}
			}
		}
	}
}

// A dependency could open a socket or start a process through the syscall
// package without importing net or os/exec. Only the two modules that wrap
// the operating system for the terminal may import it, and nothing may load
// code at run time.
func TestSecurity_DependenciesCannotReachTheOperatingSystemDirectly(t *testing.T) {
	system := map[string]bool{"syscall": true, "golang.org/x/sys/unix": true, "plugin": true, "runtime/cgo": true}
	for _, goos := range targets {
		for pkg, imported := range imports(t, goos) {
			if strings.HasPrefix(pkg, modulePath) || pkg == "golang.org/x/term" || strings.HasPrefix(pkg, "golang.org/x/sys/") {
				continue
			}
			for _, imp := range imported {
				if system[imp] {
					t.Errorf("GOOS=%s: dependency %q imports %q", goos, pkg, imp)
				}
			}
		}
	}
}

// sourceFile is one parsed Go file of this module.
type sourceFile struct {
	path       string   // slash-separated, relative to the module root
	imports    []string // import paths
	dotImports []string // packages imported as "."
	selectors  []string // "import/path.Name" for every use of an imported package
	members    []string // the name after the dot in every "x.Name", whatever x is
	idents     []string // every plain name used
	literals   []string // every string literal
}

// isTest reports whether a file is test code: a _test.go file anywhere, or
// any file under test/, where the tests and the helpers they share live.
// The plugin never imports test/ (TestSecurity_TestCodeIsNeverPartOfThePlugin).
func (f sourceFile) isTest() bool { return strings.HasSuffix(f.path, "_test.go") || f.inDir("test") }

func (f sourceFile) inDir(dir string) bool { return strings.HasPrefix(f.path, dir+"/") }

func skipDir(path string, d fs.DirEntry) bool {
	return path != "." && (strings.HasPrefix(d.Name(), ".") || d.Name() == "bin" || d.Name() == "vendor")
}

func moduleSources(t *testing.T) []sourceFile {
	t.Helper()
	var files []sourceFile
	fset := token.NewFileSet()
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if skipDir(path, d) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		parsed, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		file := sourceFile{path: filepath.ToSlash(path)}
		local := map[string]string{} // local package name -> import path
		for _, spec := range parsed.Imports {
			importPath, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			file.imports = append(file.imports, importPath)
			name := importPath[strings.LastIndex(importPath, "/")+1:]
			if spec.Name != nil {
				name = spec.Name.Name
			}
			if name == "." {
				file.dotImports = append(file.dotImports, importPath)
			}
			local[name] = importPath
		}
		ast.Inspect(parsed, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.Ident:
				file.idents = append(file.idents, node.Name)
			case *ast.SelectorExpr:
				file.members = append(file.members, node.Sel.Name)
				if ident, ok := node.X.(*ast.Ident); ok {
					if importPath, ok := local[ident.Name]; ok {
						file.selectors = append(file.selectors, importPath+"."+node.Sel.Name)
					}
				}
			case *ast.BasicLit:
				if node.Kind == token.STRING {
					if text, err := strconv.Unquote(node.Value); err == nil {
						file.literals = append(file.literals, text)
					}
				}
			}
			return true
		})
		files = append(files, file)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatal("found no Go source files")
	}
	return files
}

// Staging writes the repository's index. The code that can lead there is
// kept to one path: the pane switches staging on for its own handle, the
// list's key handling calls stageKey for the space key, and that alone
// reaches Stage and Unstage. The turn hook, which runs with nobody watching,
// is not on it. The git package enforces the same when it runs; this test
// notices a change that widens the path.
//
// The desktop app's review mod is the one other path. It has its own key
// handling, in JavaScript, and asks the engine to stage, unstage or commit
// with one request each; main.go allows the handle only for that request.
// So the engine may name the staging, committing and suggesting functions,
// and nothing else new may.
func TestSecurity_StagingIsReachedOnlyFromTheSpaceKeyOfThePane(t *testing.T) {
	// Where each name may be used, in code that is not a test.
	want := map[string][]string{
		// The pane switches staging on for its own handle.
		"AllowStaging": {"internal/git/stage.go", "main.go"},
		// The list's key handling calls stageKey, for the space key.
		"stageKey": {"internal/ui/model.go", "internal/ui/stage.go"},
		// stageKey alone leads to apply, and apply alone to Stage and Unstage.
		"apply":   {"internal/ui/stage.go"},
		"Stage":   {"internal/engine/engine.go", "internal/git/stage.go", "internal/ui/source.go", "internal/ui/stage.go"},
		"Unstage": {"internal/engine/engine.go", "internal/git/stage.go", "internal/ui/source.go", "internal/ui/stage.go"},
		// In the git package, the mode that reaches the repository's own
		// index and the two commands that run in it.
		"Staging":        {"internal/git/run.go", "internal/git/stage.go"},
		"UnstageCommand": {"internal/git/run.go", "internal/git/stage.go"},
		// A snapshot runs the same command against the plugin's private index.
		"StageCommand": {"internal/git/run.go", "internal/git/snapshot.go", "internal/git/stage.go"},

		// Committing: the pane switches it on for its own handle; C in the
		// list opens the flow, and the commit starts from one place.
		"AllowCommitting": {"internal/git/commit.go", "main.go"},
		"commitKey":       {"internal/ui/commit.go", "internal/ui/model.go"},
		"startCommit":     {"internal/ui/commit.go"},
		"CommitStaged":    {"internal/engine/engine.go", "internal/git/commit.go", "internal/ui/commit.go", "internal/ui/source.go"},
		// The git mode that commits, and the pane's note that a commit runs.
		"Committing":    {"internal/git/commit.go", "internal/git/run.go"},
		"committing":    {"internal/ui/commit.go", "internal/ui/model.go"},
		"CommitCommand": {"internal/git/commit.go", "internal/git/run.go"},
		// The read-only questions that predict what the commit runs, with
		// your environment, and the two exact uses of git config.
		"predicting":        {"internal/git/commit.go", "internal/git/run.go"},
		"programsQuery":     {"internal/git/commit.go", "internal/git/run.go"},
		"commitConfigQuery": {"internal/git/commit.go", "internal/git/run.go"},
		// The program that writes a commit message: the harness package is
		// used by the suggester and the commit flow alone, and the program
		// runs from one place, after C and y. The turn hook, which runs with
		// nobody watching, can start none.
		"harness": {"internal/app/suggest.go", "internal/engine/engine.go", "internal/harness/harness.go", "internal/harness/run.go", "internal/ui/commit.go"},
		"Suggest": {"internal/app/suggest.go", "internal/engine/engine.go", "internal/ui/commit.go"},
		// The engine switches staging and committing on per request, for the
		// requests that do them and no others.
		"StagingRequest":    {"internal/engine/engine.go", "main.go"},
		"CommittingRequest": {"internal/engine/engine.go", "main.go"},
		"startSuggest":      {"internal/ui/commit.go"},
	}
	got := map[string][]string{}
	for _, file := range moduleSources(t) {
		if file.isTest() {
			continue
		}
		for name := range want {
			if slices.Contains(file.members, name) || slices.Contains(file.idents, name) {
				got[name] = append(got[name], file.path)
			}
		}
	}
	for name, files := range want {
		slices.Sort(got[name])
		if !slices.Equal(got[name], files) {
			t.Errorf("%s is used in %v, want only %v", name, got[name], files)
		}
	}
}

// The tests, and the helpers they share, live under test/. Test code may do
// what the plugin may not, such as run git to build a scratch repository, so
// the checks above leave it out. That is safe only while nothing the plugin
// is built from imports it: not the main package, nothing under internal/.
func TestSecurity_TestCodeIsNeverPartOfThePlugin(t *testing.T) {
	testRoot := modulePath + "/test/"
	for _, goos := range targets {
		for _, pkg := range goList(t, goos, append([]string{"-deps"}, pluginPackages...)...) {
			if strings.HasPrefix(pkg, testRoot) {
				t.Errorf("GOOS=%s: %q is built into the plugin; nothing outside test/ may import test/", goos, pkg)
			}
		}
	}
	for _, file := range moduleSources(t) {
		if file.isTest() {
			continue
		}
		for _, imp := range file.imports {
			if strings.HasPrefix(imp, testRoot) {
				t.Errorf("%s imports %q; nothing outside test/ may import test/", file.path, imp)
			}
		}
	}
}

// Stricter than the linked-package check: not even a test file may import one.
func TestSecurity_NoSourceFileImportsNetwork(t *testing.T) {
	for _, file := range moduleSources(t) {
		for _, imp := range file.imports {
			if isNetworkPackage(imp) {
				t.Errorf("%s imports network package %q", file.path, imp)
			}
		}
	}
}

// cgo can call anything; unsafe can reach what the type system hides; a
// dot-import makes syscall.Socket read as plain Socket, which the checks
// below would not see. None of them is needed here, so none is allowed.
func TestSecurity_NoWaysAroundTheOtherChecks(t *testing.T) {
	for _, file := range moduleSources(t) {
		for _, imp := range file.imports {
			if imp == "C" || imp == "unsafe" || imp == "plugin" {
				t.Errorf("%s imports %q", file.path, imp)
			}
		}
		for _, imp := range file.dotImports {
			t.Errorf("%s imports %q as \".\"; imported names must be written with their package", file.path, imp)
		}
	}
}

func TestSecurity_ProcessSpawningOnlyInGitAndHarnessPackages(t *testing.T) {
	for _, file := range moduleSources(t) {
		for _, imp := range file.imports {
			// Test code may run `go list` and build git fixtures.
			if imp == "os/exec" && !file.isTest() && !file.inDir("internal/git") && !file.inDir("internal/harness") {
				t.Errorf("%s imports os/exec; only internal/git and internal/harness may run programs", file.path)
			}
		}
		for _, sel := range file.selectors {
			if sel == "os.StartProcess" {
				t.Errorf("%s uses %s; programs are run only through os/exec in internal/git and internal/harness", file.path, sel)
			}
		}
	}
}

// Everything the plugin's own code takes from the syscall package, by
// package. Anything else, including Syscall, RawSyscall, ForkExec, Exec and
// every other socket family, fails the test below.
var syscallUse = map[string][]string{
	// The Unix socket to Herdr.
	"internal/herdr": {
		"Socket", "AF_UNIX", "SOCK_STREAM", "Connect", "SockaddrUnix", "Close", "CloseOnExec", "ForkLock",
		"SetsockoptTimeval", "SOL_SOCKET", "SO_RCVTIMEO", "SO_SNDTIMEO", "NsecToTimeval", "EAGAIN",
	},
	// Window size changes and the signals that end the pane.
	"internal/tty": {"SIGWINCH", "SIGHUP", "SIGTERM", "SIGINT"},
	// Opening a file without following a symlink or blocking on a pipe, and
	// telling "a folder on the way is now a file" from other read errors.
	"internal/git": {"O_NOFOLLOW", "O_NONBLOCK", "ENOTDIR"},
	// Running the agent program in a process group of its own, and ending
	// that group: asked first, killed if it does not end.
	"internal/harness": {"SysProcAttr", "Kill", "SIGTERM", "SIGKILL"},
}

// The fake Herdr in the tests of internal/herdr, under test/herdr, listens on
// a Unix socket.
var syscallUseInTests = map[string][]string{
	"test/herdr": {"Socket", "AF_UNIX", "SOCK_STREAM", "Bind", "Listen", "Accept", "SockaddrUnix", "Close"},
}

func TestSecurity_SyscallIsUsedOnlyForTheListedNames(t *testing.T) {
	allowed := func(table map[string][]string, file sourceFile, name string) bool {
		for dir, names := range table {
			if file.inDir(dir) {
				for _, n := range names {
					if n == name {
						return true
					}
				}
			}
		}
		return false
	}
	for _, file := range moduleSources(t) {
		for _, sel := range file.selectors {
			dot := strings.LastIndex(sel, ".")
			pkg, name := sel[:dot], sel[dot+1:]
			if pkg != "syscall" && pkg != "golang.org/x/sys/unix" {
				continue
			}
			if allowed(syscallUse, file, name) || (file.isTest() && allowed(syscallUseInTests, file, name)) {
				continue
			}
			t.Errorf("%s uses %s, which is not on the list of what this package may take from syscall", file.path, sel)
		}
	}
}

// allowedHerdrRequests is every request the plugin may send to Herdr. Each
// one reads, or opens, focuses or closes the plugin's own pane, except
// pane.send_input, which is how comments are pasted, submitting nothing.
// Requests that submit to an agent (agent.prompt), press keys
// (agent.send_keys, pane.send_keys, pane.run) or type text so that line
// breaks act as Enter (pane.send_text) are not here. A commit message is
// written by a program the plugin runs itself, not by an agent in Herdr.
var allowedHerdrRequests = []string{
	"agent.get", "agent.list",
	"pane.get", "pane.list", "pane.process_info", "pane.send_input",
	"plugin.pane.close", "plugin.pane.focus", "plugin.pane.open",
}

// The list is enforced where requests are sent (internal/herdr refuses any
// other, see TestClient_Call_RefusesEveryRequestThatIsNotOnTheList in
// test/herdr/socket). This test
// pins that list, so that widening it has to be done here, in plain sight,
// and in SECURITY.md.
func TestSecurity_TheRequestsHerdrCanBeSentAreExactlyTheDocumentedOnes(t *testing.T) {
	if got := strings.Join(herdr.AllowedRequests(), " "); got != strings.Join(allowedHerdrRequests, " ") {
		t.Errorf("internal/herdr allows: %s\nthis test expects:      %s", got, strings.Join(allowedHerdrRequests, " "))
	}

	// SECURITY.md lists the same requests, one per table row.
	doc, err := os.ReadFile("SECURITY.md")
	if err != nil {
		t.Fatal(err)
	}
	var documented []string
	for _, match := range regexp.MustCompile("(?m)^\\| `([a-z_.]+)` \\|").FindAllStringSubmatch(string(doc), -1) {
		if strings.Contains(match[1], ".") {
			documented = append(documented, match[1])
		}
	}
	sort.Strings(documented)
	if strings.Join(documented, " ") != strings.Join(allowedHerdrRequests, " ") {
		t.Errorf("SECURITY.md lists: %s\nallowed:           %s", strings.Join(documented, " "), strings.Join(allowedHerdrRequests, " "))
	}

	// And the name of no other request appears in the code, as far as that
	// can be read off string literals.
	requestName := regexp.MustCompile(`^(agent|pane|plugin|tab|workspace|worktree|layout|server|session|events|notification|popup|integration|client|client_shell|command)\.[a-z_.]+$`)
	allowed := map[string]bool{}
	for _, name := range allowedHerdrRequests {
		allowed[name] = true
	}
	for _, file := range moduleSources(t) {
		if file.isTest() {
			continue
		}
		for _, literal := range file.literals {
			if requestName.MatchString(literal) && !allowed[literal] {
				t.Errorf("%s names the Herdr request %q, which is not allowed", file.path, literal)
			}
		}
	}
}

// allowedPrograms is every program the plugin may start: git, and the agent
// programs that can write a commit message, run by internal/harness after C
// and y. internal/git runs nothing but git; internal/harness runs nothing but
// its list, each with fixed arguments.
var allowedPrograms = []string{"git", "claude", "codex"}

// This pins the list, so that widening it has to be done here, in plain
// sight, and in SECURITY.md.
func TestSecurity_TheProgramsThePluginCanStartAreExactlyTheDocumentedOnes(t *testing.T) {
	if got := strings.Join(append([]string{"git"}, harness.Names()...), " "); got != strings.Join(allowedPrograms, " ") {
		t.Errorf("the plugin can start: %s\nthis test expects:    %s", got, strings.Join(allowedPrograms, " "))
	}

	// SECURITY.md lists the same programs, one per row of its table.
	doc, err := os.ReadFile("SECURITY.md")
	if err != nil {
		t.Fatal(err)
	}
	section := string(doc)
	start := strings.Index(section, "\n## Programs it runs\n")
	if start < 0 {
		t.Fatal(`SECURITY.md has no "## Programs it runs" section`)
	}
	section = section[start+1:]
	if end := strings.Index(section[3:], "\n## "); end >= 0 {
		section = section[:end+3]
	}
	var documented []string
	for _, match := range regexp.MustCompile("(?m)^\\| `([a-z]+)` \\|").FindAllStringSubmatch(section, -1) {
		documented = append(documented, match[1])
	}
	if strings.Join(documented, " ") != strings.Join(allowedPrograms, " ") {
		t.Errorf("SECURITY.md lists: %s\nallowed:           %s", strings.Join(documented, " "), strings.Join(allowedPrograms, " "))
	}

	// A process is started in two places only.
	starters := map[string]bool{"internal/git/run.go": true, "internal/harness/run.go": true}
	for _, file := range moduleSources(t) {
		if file.isTest() {
			continue
		}
		for _, sel := range file.selectors {
			if (sel == "os/exec.Command" || sel == "os/exec.CommandContext") && !starters[file.path] {
				t.Errorf("%s uses %s; a program is started only in internal/git/run.go and internal/harness/run.go", file.path, sel)
			}
		}
	}
}

// Source that looks different from what it is cannot be reviewed. Characters
// that draw nothing (zero-width spaces, right-to-left overrides, variation
// selectors, fillers and the like) and control characters must be written as
// escapes, never as the characters. This uses the same definition of
// "invisible" as the pane does for the code it shows.
func TestSecurity_SourceHasNoInvisibleCharacters(t *testing.T) {
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if skipDir(path, d) {
				return filepath.SkipDir
			}
			return nil
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		line := 1
		for _, r := range string(content) {
			switch {
			case r == '\n':
				line++
			case tty.Invisible(r), r < 0x20 && r != '\t' && r != '\r', r >= 0x7f && r < 0xa0:
				t.Errorf("%s:%d contains the invisible character %U; write it as an escape", filepath.ToSlash(path), line, r)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

type manifestCommand struct {
	ID          string   `toml:"id"`
	Title       string   `toml:"title"`
	Description string   `toml:"description"`
	Contexts    []string `toml:"contexts"`
	Placement   string   `toml:"placement"`
	On          string   `toml:"on"`
	Command     []string `toml:"command"`
}

type manifestFile struct {
	ID              string            `toml:"id"`
	Name            string            `toml:"name"`
	Version         string            `toml:"version"`
	MinHerdrVersion string            `toml:"min_herdr_version"`
	Description     string            `toml:"description"`
	Platforms       []string          `toml:"platforms"`
	Actions         []manifestCommand `toml:"actions"`
	Panes           []manifestCommand `toml:"panes"`
	Events          []manifestCommand `toml:"events"`
}

func ids(entries []manifestCommand) []string {
	var out []string
	for _, entry := range entries {
		out = append(out, entry.ID)
	}
	sort.Strings(out)
	return out
}

func TestSecurity_ManifestShape(t *testing.T) {
	var m manifestFile
	meta, err := toml.DecodeFile("herdr-plugin.toml", &m)
	if err != nil {
		t.Fatal(err)
	}
	// [[build]], [[startup]], [[link_handlers]] and anything else unexpected land here.
	if extra := meta.Undecoded(); len(extra) > 0 {
		t.Errorf("manifest has entries this plugin must not declare: %v", extra)
	}
	if m.ID != "bbotiroff.herdr-review-me" {
		t.Errorf("id = %q", m.ID)
	}
	if m.Name == "" || m.Version == "" || m.MinHerdrVersion == "" {
		t.Errorf("name, version and min_herdr_version are required: %+v", m)
	}
	if got := strings.Join(m.Platforms, ","); got != "macos,linux" {
		t.Errorf("platforms = %q, want macos,linux", got)
	}
	if got := strings.Join(ids(m.Actions), ","); got != "close,open,toggle" {
		t.Errorf("actions = %q, want close,open,toggle", got)
	}
	if len(m.Panes) != 1 || m.Panes[0].ID != "review" || m.Panes[0].Placement != "overlay" {
		t.Errorf("want exactly one pane \"review\" with placement overlay, got %+v", m.Panes)
	}
	// The one thing Herdr runs without being asked: the turn hook.
	if len(m.Events) != 1 || m.Events[0].On != "pane.agent_status_changed" ||
		strings.Join(m.Events[0].Command, " ") != binary+" on-agent-status" {
		t.Errorf("want exactly one event hook, pane.agent_status_changed -> %s on-agent-status, got %+v", binary, m.Events)
	}

	var all []manifestCommand
	all = append(all, m.Actions...)
	all = append(all, m.Panes...)
	all = append(all, m.Events...)
	for _, entry := range all {
		if len(entry.Command) < 2 || entry.Command[0] != binary {
			t.Errorf("entry %q: command %v must be [%q, <subcommand>]", entry.ID+entry.On, entry.Command, binary)
		}
		for _, arg := range entry.Command {
			if strings.HasSuffix(arg, ".sh") || arg == "sh" || arg == "bash" || arg == "zsh" || arg == "-c" {
				t.Errorf("entry %q: command %v must not involve a shell", entry.ID+entry.On, entry.Command)
			}
		}
	}
}
