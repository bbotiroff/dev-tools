package gittest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

var Ctx = context.Background()

// TestRepo is a real git repository in a temporary directory. Fixtures are
// built with plain git commands; the code under test never sees those.
type TestRepo struct {
	T   *testing.T
	Dir string
}

// Isolate keeps the developer's own git configuration out of the tests.
func Isolate(t *testing.T) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
}

func TempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir()) // macOS: /var -> /private/var
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func NewTestRepo(t *testing.T) *TestRepo {
	t.Helper()
	Isolate(t)
	r := &TestRepo{T: t, Dir: TempDir(t)}
	r.Git("init", "-q", "-b", "main")
	return r
}

// Git runs a fixture command and returns its trimmed output.
func (r *TestRepo) Git(args ...string) string {
	r.T.Helper()
	return r.GitEnv(nil, args...)
}

func (r *TestRepo) GitEnv(env []string, args ...string) string {
	r.T.Helper()
	full := append([]string{
		"-c", "user.name=Test", "-c", "user.email=test@example.com",
		"-c", "commit.gpgsign=false", "-c", "core.fsmonitor=false",
	}, args...)
	cmd := exec.Command("git", full...)
	cmd.Dir = r.Dir
	cmd.Env = append(os.Environ(), env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.T.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func (r *TestRepo) Write(path, content string) {
	r.T.Helper()
	full := filepath.Join(r.Dir, path)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		r.T.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		r.T.Fatal(err)
	}
}

func (r *TestRepo) Remove(path string) {
	r.T.Helper()
	if err := os.Remove(filepath.Join(r.Dir, path)); err != nil {
		r.T.Fatal(err)
	}
}

// Commit stages everything and commits it, returning the new commit's hash.
func (r *TestRepo) Commit(message string) string {
	r.T.Helper()
	r.Git("add", "-A")
	r.Git("commit", "-q", "--allow-empty", "-m", message)
	return r.Git("rev-parse", "HEAD")
}

// Open returns the repository as the pane sees it, with a fresh data folder
// and with staging switched on. Every test that says reading leaves the
// repository untouched is then about the handle that could write to it.
func (r *TestRepo) Open() *git.Repo {
	r.T.Helper()
	repo := r.OpenUnattended()
	repo.AllowStaging()
	return repo
}

// OpenUnattended returns the repository as the turn hook sees it: staging
// was never switched on.
func (r *TestRepo) OpenUnattended() *git.Repo {
	r.T.Helper()
	repo, err := git.Open(Ctx, r.Dir, TempDir(r.T))
	if err != nil {
		r.T.Fatal(err)
	}
	return repo
}

// State fingerprints every file under the repository, .git included: path,
// mode, content and, for everything under .git, the modification time. Two
// equal states mean nothing was added, removed, modified or even touched
// anywhere in the index, objects or refs, and nothing was added, removed or
// modified in the working tree.
func (r *TestRepo) State() map[string]string {
	r.T.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(r.Dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(r.Dir, path)
		info, err := d.Info()
		if err != nil {
			return err
		}
		if d.IsDir() {
			out[rel+"/"] = info.Mode().String()
			return nil
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(content)
		out[rel] = info.Mode().String() + " " + hex.EncodeToString(sum[:])
		if rel == ".git" || strings.HasPrefix(rel, ".git"+string(filepath.Separator)) {
			// git "freshens" an object it is asked to write again by updating
			// its timestamp, which changes what a later gc removes.
			out[rel] += " " + info.ModTime().Format(time.RFC3339Nano)
		}
		return nil
	})
	if err != nil {
		r.T.Fatal(err)
	}
	return out
}

// Age sets the timestamp of every file under .git to some days ago, so that a
// later touch cannot hide inside the clock's resolution.
func (r *TestRepo) Age() {
	r.T.Helper()
	past := time.Now().Add(-72 * time.Hour)
	err := filepath.WalkDir(filepath.Join(r.Dir, ".git"), func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		return os.Chtimes(path, past, past)
	})
	if err != nil {
		r.T.Fatal(err)
	}
}

// AssertUntouched fails if the repository differs from an earlier state.
func (r *TestRepo) AssertUntouched(before map[string]string) {
	r.T.Helper()
	after := r.State()
	for path, was := range before {
		now, ok := after[path]
		switch {
		case !ok:
			r.T.Errorf("repository changed: %s was removed", path)
		case now != was:
			r.T.Errorf("repository changed: %s was modified", path)
		}
	}
	for path := range after {
		if _, ok := before[path]; !ok {
			r.T.Errorf("repository changed: %s was created", path)
		}
	}
}

func ChangesText(changes []git.Change) string {
	var b strings.Builder
	for _, c := range changes {
		b.WriteByte(c.Status)
		b.WriteString(" ")
		if c.OldPath != "" {
			b.WriteString(c.OldPath + " -> ")
		}
		b.WriteString(strings.ReplaceAll(c.Path, "\n", `\n`))
		b.WriteString("\n")
	}
	return b.String()
}

func WantChanges(t *testing.T, got []git.Change, want ...string) {
	t.Helper()
	wantText := ""
	if len(want) > 0 {
		wantText = strings.Join(want, "\n") + "\n"
	}
	if gotText := ChangesText(got); gotText != wantText {
		t.Errorf("changes:\n%swant:\n%s", gotText, wantText)
	}
}
