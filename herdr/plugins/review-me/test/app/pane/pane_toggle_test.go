package pane_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

// The review opens as an overlay over the whole tab. Herdr always puts an
// overlay over the active pane and refuses a request that names another one
// ("overlay and popup plugin panes target the active pane"), so the request
// names no pane and no direction.
func TestActions_Toggle_OpensAnOverlayWhenNoneExists(t *testing.T) {
	api, actions, _ := fixture(t)

	if err := actions.Toggle(); err != nil {
		t.Fatal(err)
	}
	want := []herdr.OpenParams{{
		PluginID:   "bbotiroff.herdr-review-me",
		Entrypoint: "review",
		Placement:  "overlay",
		Focus:      true,
		Env:        map[string]string{"REVIEW_ME_REPO_DIR": "/repo"},
	}}
	if !reflect.DeepEqual(api.opened, want) {
		t.Errorf("opened = %+v\nwant     %+v", api.opened, want)
	}
	if len(api.closed) != 0 {
		t.Errorf("closed = %v, want nothing closed", api.closed)
	}
}

func TestActions_Toggle_ClosesTheReviewPaneWhenItExists(t *testing.T) {
	api, actions, review := fixture(t)
	api.addPane(herdr.Pane{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3"}, review)

	if err := actions.Toggle(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(api.closed, []string{"w3:p2"}) {
		t.Errorf("closed = %v, want [w3:p2]", api.closed)
	}
	if len(api.opened) != 0 {
		t.Errorf("opened = %+v, want nothing opened", api.opened)
	}
}

func TestActions_Toggle_NeverClosesPanesThatAreNotOurs(t *testing.T) {
	api, actions, review := fixture(t)
	// Same program name, different file: someone else's review-me.
	api.addPane(herdr.Pane{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3"},
		herdr.Process{Name: "review-me", Argv: []string{"/somewhere/else/review-me", "pane"}})
	// Our binary, but not the pane entrypoint.
	api.addPane(herdr.Pane{PaneID: "w3:p3", TabID: "w3:t1", WorkspaceID: "w3"},
		herdr.Process{Name: "review-me", Argv: []string{"./bin/review-me", "version"}, Cwd: review.Cwd})
	// A process Herdr could not describe.
	api.addPane(herdr.Pane{PaneID: "w3:p4", TabID: "w3:t1", WorkspaceID: "w3"}, herdr.Process{Name: "node"})

	if err := actions.Toggle(); err != nil {
		t.Fatal(err)
	}
	if len(api.closed) != 0 {
		t.Errorf("closed = %v, want nothing closed", api.closed)
	}
	if len(api.opened) != 1 {
		t.Errorf("opened %d panes, want 1", len(api.opened))
	}
}

func TestActions_Toggle_IgnoresReviewPanesInOtherTabs(t *testing.T) {
	api, actions, review := fixture(t)
	api.addPane(herdr.Pane{PaneID: "w3:p7", TabID: "w3:t2", WorkspaceID: "w3"}, review)

	if err := actions.Toggle(); err != nil {
		t.Fatal(err)
	}
	if len(api.closed) != 0 || len(api.opened) != 1 {
		t.Errorf("closed = %v, opened = %d; want the other tab's pane left alone and a new one opened", api.closed, len(api.opened))
	}
}

func TestActions_Toggle_NeedsAWorkspaceAndTab(t *testing.T) {
	api, actions, _ := fixture(t)
	actions.Ctx.TabID = ""

	if err := actions.Toggle(); err == nil {
		t.Fatal("want an error when Herdr gave no tab to act in")
	}
	if len(api.opened) != 0 {
		t.Errorf("opened = %d, want 0", len(api.opened))
	}
}
