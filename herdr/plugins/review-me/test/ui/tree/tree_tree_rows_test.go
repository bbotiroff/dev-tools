package tree_test

import (
	"reflect"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestTreeRows_WithNothingStagedTheListHasNoSections(t *testing.T) {
	m := uitest.Sized(uitest.StagingSource(), uitest.Wide)

	uitest.WantDrawn(t, m, uitest.Wide, " ▾ app ", "   M  model.go ")
	uitest.WantNotDrawn(t, m, uitest.Wide, "Staged (", "Changes (")
}

func TestTreeRows_StagedFilesAreInTheirOwnSectionAtTheTop(t *testing.T) {
	src := uitest.StagingSource()
	src.ChangeLists[git.Uncommitted][1].Staged = true // app/view.go
	src.ChangeLists[git.Uncommitted][2] = git.Change{Status: 'A', Path: "docs/notes.md", Staged: true}
	m := uitest.Sized(src, uitest.Wide)

	var list []string
	for _, row := range uitest.Drawn(m, uitest.Wide) {
		if cut := strings.Index(row, "│"); cut > 0 {
			if text := strings.TrimRight(row[:cut], " "); text != "" {
				list = append(list, text)
			}
		}
	}
	want := []string{
		" Staged (2)",
		" ▾ app",
		"   M  view.go",
		" ▾ docs",
		"   A  notes.md",
		" Changes (2)",
		" ▾ app",
		"   M  model.go",
		" M  main.go",
	}
	if !reflect.DeepEqual(list, want) {
		t.Errorf("the list:\n%s\nwant:\n%s", strings.Join(list, "\n"), strings.Join(want, "\n"))
	}
	if got := uitest.CursorRow(m); got != "staged app/view.go" {
		t.Errorf("the list starts on %q, want its first file", got)
	}
}

// Found by an independent review. Rows were told apart by a text key, and a
// folder's key was its path. A folder can be named anything but "/" and NUL,
// including exactly what the headings were keyed by: the cursor then showed
// on the heading, where Space acts on a whole section.
func TestTreeRows_AFolderWhoseNameLooksLikeAnInternalKeyIsJustAFolder(t *testing.T) {
	for _, name := range []string{"\x01staged", "\x01changes", "\x00x", "\x02main.go"} {
		if strings.ContainsRune(name, 0) {
			continue // no path holds a NUL
		}
		src := uitest.StagingSource()
		src.ChangeLists[git.Uncommitted] = []git.Change{
			{Status: 'M', Path: "main.go", Staged: true},
			{Status: 'M', Path: name + "/inside.go"},
			{Status: 'M', Path: "other.go"},
		}
		m := uitest.Sized(src, uitest.Wide)

		uitest.GoToRow(t, m, name+"/")
		uitest.Press(m, uitest.Space)

		uitest.WantCalls(t, "stage", src.StageCalls, []string{name + "/inside.go"})
		uitest.WantCalls(t, "unstage", src.UnstageCalls)
	}
}

func TestTreeRows_NestsFilesUnderTheirFolders(t *testing.T) {
	wantOutline(t, uitest.Changed("app/model/user.go", "app/server.go", "app/view/page.go", "main.go"), nil,
		"app/",
		"  model/",
		"    user.go",
		"  view/",
		"    page.go",
		"  server.go",
		"main.go")
}

// A folder that holds nothing but one folder is not worth a row of its own.
func TestTreeRows_JoinsAFolderWithItsOnlySubfolder(t *testing.T) {
	wantOutline(t, uitest.Changed("claude/skills/gh-stack/SKILL.md", "claude/skills/herdr/SKILL.md", "docs/guide/intro/start.md"), nil,
		"claude/skills/",
		"  gh-stack/",
		"    SKILL.md",
		"  herdr/",
		"    SKILL.md",
		"docs/guide/intro/",
		"  start.md")
}

func TestTreeRows_AFoldedFolderHidesWhatIsInIt(t *testing.T) {
	changes := uitest.Changed("app/model/user.go", "app/server.go", "lib/util.go", "main.go")

	wantOutline(t, changes, map[string]bool{"app": true},
		"app/",
		"lib/",
		"  util.go",
		"main.go")
	wantOutline(t, changes, map[string]bool{"app/model": true},
		"app/",
		"  model/",
		"  server.go",
		"lib/",
		"  util.go",
		"main.go")
}

// git lists a repository nested in this one as a path ending in a slash.
func TestTreeRows_APathEndingInASlashIsAnEntryWithAName(t *testing.T) {
	wantOutline(t, uitest.Changed("vendor/nested/", "vendor/readme.txt"), nil,
		"vendor/",
		"  nested/",
		"  readme.txt")
	rows := ui.TreeRows(ui.TreeOrder(uitest.Changed("vendor/nested/", "vendor/readme.txt")), nil)
	if rows[1].Dir != "" || rows[1].File != 0 {
		t.Errorf("the nested repository is drawn as a folder, not as an entry: %+v", rows[1])
	}
}

// A file was deleted and a folder of the same name created.
func TestTreeRows_AFileAndAFolderOfTheSameNameAreBothListed(t *testing.T) {
	wantOutline(t, uitest.Changed("config", "config/dev.toml"), nil,
		"config/",
		"  dev.toml",
		"config")
}

func TestTreeRows_PointAtTheirFilesInOrder(t *testing.T) {
	changes := ui.TreeOrder(uitest.Changed("b.go", "a/x.go", "a/y.go"))
	var files []string
	for _, row := range ui.TreeRows(changes, nil) {
		if row.Dir == "" {
			files = append(files, changes[row.File].Path)
		}
	}
	if want := []string{"a/x.go", "a/y.go", "b.go"}; !reflect.DeepEqual(files, want) {
		t.Errorf("files in tree order = %v, want %v", files, want)
	}
}
