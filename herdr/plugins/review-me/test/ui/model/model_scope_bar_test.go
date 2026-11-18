package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_ScopeBar_NamesAllFourScopes(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})
	uitest.WantOnScreen(t, m, "u uncommitted", "b branch", "t last turn", "g commits")
}

func TestModel_ScopeBar_ANarrowPaneStillNamesTheActiveScope(t *testing.T) {
	m := narrowModel(uitest.NewSource())
	for _, c := range []struct{ keys, want string }{
		{"u", "uncommitted"},
		{"b", "branch"},
		{"t", "last turn"},
		{"g", ""}, // opens the picker; the scope is unchanged
	} {
		uitest.Press(m, c.keys)
		if bar := uitest.Drawn(m, uitest.Narrow)[1]; !strings.Contains(bar, c.want) {
			t.Errorf("after %s the scope bar reads %q, want it to name %q", c.keys, bar, c.want)
		}
	}
	uitest.Press(m, "enter")
	if bar := uitest.Drawn(m, uitest.Narrow)[1]; !strings.Contains(bar, "commits") {
		t.Errorf("in the commits scope the bar reads %q", bar)
	}
	// The other scopes stay reachable: their keys are still shown.
	for _, key := range []string{"u", "b", "t"} {
		if bar := uitest.Drawn(m, uitest.Narrow)[1]; !strings.Contains(bar, key) {
			t.Errorf("scope bar %q no longer shows the key %q", bar, key)
		}
	}
}

func TestModel_ScopeBar_AWidePaneNamesEveryScopeInFull(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})
	bar := uitest.Drawn(m, 80)[1]
	for _, name := range []string{"u uncommitted", "b branch", "t last turn", "g commits"} {
		if !strings.Contains(bar, name) {
			t.Errorf("scope bar %q does not show %q", bar, name)
		}
	}
}

// The bar is exactly 51 columns with every scope named in full; a pane that
// wide must show all of it. (Seen live: "g commit…" in a 51-column pane.)
func TestModel_ScopeBar_IsNotCutWhenItFitsExactly(t *testing.T) {
	m := uitest.Start(uitest.NewSource(), ui.Options{})
	m.Update(tty.Resize{Width: 51, Height: 20})

	if bar := uitest.Drawn(m, 51)[1]; !strings.Contains(bar, "g commits") || strings.Contains(bar, "…") {
		t.Errorf("scope bar = %q, want all four scopes in full", bar)
	}
	m.Update(tty.Resize{Width: 50, Height: 20})
	if bar := uitest.Drawn(m, 50)[1]; strings.Contains(bar, "…") || !strings.Contains(bar, "u uncommitted") {
		t.Errorf("one column narrower, the bar = %q, want the compact form with nothing cut", bar)
	}
}
