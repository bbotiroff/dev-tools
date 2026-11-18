package pane_test

import (
	"errors"
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestActions_ReviewPane_APaneThatVanishedDuringLookupIsSkipped(t *testing.T) {
	api, actions, review := fixture(t)
	api.addPane(herdr.Pane{PaneID: "w3:p2", TabID: "w3:t1", WorkspaceID: "w3"})
	api.processErr["w3:p2"] = &herdr.Error{Code: "pane_not_found", Message: "gone"}
	api.addPane(herdr.Pane{PaneID: "w3:p3", TabID: "w3:t1", WorkspaceID: "w3"}, review)

	if err := actions.Toggle(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(api.closed, []string{"w3:p3"}) {
		t.Errorf("closed = %v, want [w3:p3]", api.closed)
	}
}

func TestActions_ReviewPane_ATransportFailureDuringLookupStopsTheAction(t *testing.T) {
	api, actions, _ := fixture(t)
	api.processErr["w3:p1"] = errors.New("herdr pane.process_info: read: no response within 5s")

	if err := actions.Toggle(); err == nil {
		t.Fatal("want an error; opening a pane without knowing whether one exists could open a second")
	}
	if len(api.opened) != 0 || len(api.closed) != 0 {
		t.Errorf("opened = %d, closed = %v; want no changes after a failed lookup", len(api.opened), api.closed)
	}
}
