package run_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/git"
)

func TestCheckVersion_AcceptsOnlyNewEnoughVersions(t *testing.T) {
	for output, wantOK := range map[string]bool{
		"git version 2.54.0 (Apple Git-157)": true,
		"git version 2.45.0":                 true,
		"git version 2.45.1.windows.1":       true,
		"git version 3.0.0":                  true,
		"git version 2.44.9":                 false,
		"git version 2.39.5 (Apple Git-154)": false,
		"git version 1.8.3.1":                false,
		"something else":                     false,
		"":                                   false,
	} {
		if err := git.CheckVersion(output); (err == nil) != wantOK {
			t.Errorf("checkVersion(%q) = %v, want ok=%v", output, err, wantOK)
		}
	}
}
