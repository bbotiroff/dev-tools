package pane_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestActions_Close_ClosesAnExistingPaneAndIsANoOpOtherwise(t *testing.T) {
	api, actions, review := fixture(t)

	if err := actions.Close(); err != nil {
		t.Fatal(err)
	}
	if len(api.closed) != 0 || len(api.opened) != 0 {
		t.Errorf("with no review pane: closed = %v, opened = %d; want no calls", api.closed, len(api.opened))
	}

	api.addPane(herdr.Pane{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3"}, review)
	if err := actions.Close(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(api.closed, []string{"w3:p2"}) {
		t.Errorf("closed = %v, want [w3:p2]", api.closed)
	}
}
