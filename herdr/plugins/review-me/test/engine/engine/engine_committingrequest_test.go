package engine_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/engine"
)

func TestCommittingRequest_OnlyCommit(t *testing.T) {
	for _, request := range engine.Requests {
		if engine.CommittingRequest(request) != (request == "commit") {
			t.Errorf("CommittingRequest(%q) = %v", request, request != "commit")
		}
	}
}
