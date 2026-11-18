package gittest

import (
	"os"
	"path/filepath"
	"time"
)

// MakeStatDirty rewrites a tracked file with identical content but a different
// timestamp. Git then cannot trust its cached stat data, which is exactly the
// situation in which it would like to rewrite the index.
func MakeStatDirty(r *TestRepo, path string) {
	r.T.Helper()
	full := filepath.Join(r.Dir, path)
	content, err := os.ReadFile(full)
	if err != nil {
		r.T.Fatal(err)
	}
	if err := os.WriteFile(full, content, 0o644); err != nil {
		r.T.Fatal(err)
	}
	past := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(full, past, past); err != nil {
		r.T.Fatal(err)
	}
}
