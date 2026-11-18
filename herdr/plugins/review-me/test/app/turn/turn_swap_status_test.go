package turn_test

import (
	"testing"
	"time"
)

// A status saved long ago says nothing about the present: the session may
// have ended while the agent was "working".
func TestTurnHook_SwapStatus_AStaleSavedStatusIsIgnored(t *testing.T) {
	f := newHookFixture(t)
	f.status("working")
	f.now = f.now.Add(13 * time.Hour)

	f.status("working")

	if turn, _ := f.turn(); !turn.StartedAt.Equal(f.now) {
		t.Errorf("turn started at %v, want a new turn at %v", turn.StartedAt, f.now)
	}
}
