package commit_test

import (
	"bytes"
	"sync"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

func hookNames(hooks []git.Hook) []string {
	var names []string
	for _, hook := range hooks {
		names = append(names, hook.Name)
	}
	return names
}

// lockedBuffer is a writer that the commit's goroutines and the test can
// share.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
