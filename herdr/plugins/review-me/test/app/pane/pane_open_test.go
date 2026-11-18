package pane_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestActions_Open_FocusesAnExistingPaneInsteadOfOpeningASecond(t *testing.T) {
	api, actions, review := fixture(t)
	api.addPane(herdr.Pane{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3"}, review)

	if err := actions.Open(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(api.focused, []string{"w3:p2"}) || len(api.opened) != 0 {
		t.Errorf("focused = %v, opened = %d; want focus on w3:p2 and nothing opened", api.focused, len(api.opened))
	}
}

func TestActions_Open_OpensWhenNoneExists(t *testing.T) {
	api, actions, _ := fixture(t)

	if err := actions.Open(); err != nil {
		t.Fatal(err)
	}
	if len(api.opened) != 1 || len(api.focused) != 0 {
		t.Errorf("opened = %d, focused = %v", len(api.opened), api.focused)
	}
}
