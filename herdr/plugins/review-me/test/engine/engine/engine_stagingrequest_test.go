package engine_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/engine"
)

func TestStagingRequest_OnlyStageAndUnstage(t *testing.T) {
	for _, request := range engine.Requests {
		want := request == "stage" || request == "unstage"
		if engine.StagingRequest(request) != want {
			t.Errorf("StagingRequest(%q) = %v", request, !want)
		}
	}
}
