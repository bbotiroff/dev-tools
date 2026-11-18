package socket_test

import (
	"errors"
	"testing"
	"time"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/herdr/herdrtest"
)

func TestClient_Call_SendsOneJSONLineAndDecodesResult(t *testing.T) {
	path, seen := herdrtest.FakeServer(t, func(req herdrtest.Request) string {
		return `{"id":"` + req.ID + `","result":{"type":"pong","count":7}}`
	})
	client := &herdr.Client{SocketPath: path, Timeout: time.Second}

	var result struct {
		Type  string `json:"type"`
		Count int    `json:"count"`
	}
	if err := client.Call("pane.list", nil, &result); err != nil {
		t.Fatal(err)
	}
	if result.Type != "pong" || result.Count != 7 {
		t.Errorf("result = %+v", result)
	}

	req := <-seen
	if req.Method != "pane.list" {
		t.Errorf("method = %q", req.Method)
	}
	if req.ID == "" {
		t.Error("request id is empty")
	}
	if string(req.Params) != "{}" {
		t.Errorf("nil params must be sent as {}, got %s", req.Params)
	}
}

func TestClient_Call_SendsParams(t *testing.T) {
	path, seen := herdrtest.FakeServer(t, func(req herdrtest.Request) string { return `{"id":"x","result":{}}` })
	client := &herdr.Client{SocketPath: path, Timeout: time.Second}

	if err := client.Call("pane.get", map[string]string{"pane_id": "w1:p2"}, nil); err != nil {
		t.Fatal(err)
	}
	if req := <-seen; string(req.Params) != `{"pane_id":"w1:p2"}` {
		t.Errorf("params = %s", req.Params)
	}
}

func TestClient_Call_ReturnsHerdrError(t *testing.T) {
	path, _ := herdrtest.FakeServer(t, func(req herdrtest.Request) string {
		return `{"id":"x","error":{"code":"pane_not_found","message":"no such pane"}}`
	})
	client := &herdr.Client{SocketPath: path, Timeout: time.Second}

	err := client.Call("pane.get", nil, nil)
	var herdrErr *herdr.Error
	if !errors.As(err, &herdrErr) {
		t.Fatalf("want *Error, got %T: %v", err, err)
	}
	if herdrErr.Code != "pane_not_found" || herdrErr.Message != "no such pane" {
		t.Errorf("error = %+v", herdrErr)
	}
}

func TestClient_Call_TimesOutWhenServerIsSilent(t *testing.T) {
	path, _ := herdrtest.FakeServer(t, func(herdrtest.Request) string { return "" })
	client := &herdr.Client{SocketPath: path, Timeout: 100 * time.Millisecond}

	start := time.Now()
	err := client.Call("pane.list", nil, nil)
	if err == nil {
		t.Fatal("want a timeout error, got nil")
	}
	var herdrErr *herdr.Error
	if errors.As(err, &herdrErr) {
		t.Errorf("a timeout is a transport error, not a Herdr error: %v", err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Errorf("timeout took %v, want about 100ms", elapsed)
	}
}

func TestClient_Call_FailsWhenSocketIsMissing(t *testing.T) {
	client := &herdr.Client{SocketPath: "/tmp/rvw-does-not-exist/s", Timeout: time.Second}
	if err := client.Call("pane.list", nil, nil); err == nil {
		t.Fatal("want an error for a missing socket")
	}
}

// The list of requests is enforced where requests are sent, not only by
// reading the source: whatever code asks, nothing else leaves the plugin.
func TestClient_Call_RefusesEveryRequestThatIsNotOnTheList(t *testing.T) {
	path, seen := herdrtest.FakeServer(t, func(req herdrtest.Request) string { return `{"id":"x","result":{}}` })
	client := &herdr.Client{SocketPath: path, Timeout: time.Second}

	for _, method := range []string{
		"agent.prompt", "agent.read", "agent.send_keys", "agent.start", "agent.wait", "pane.send_keys", "pane.send_text", "pane.run", "pane.read",
		"pane.close", "pane.split", "tab.close", "workspace.close", "server.stop", "plugin.link",
		"plugin.action.invoke", "notification.show", "events.subscribe", "ping", "", "pane.send_input ",
	} {
		err := client.Call(method, map[string]string{"pane_id": "w1:p1", "text": "x"}, nil)
		if !errors.Is(err, herdr.ErrNotAllowed) {
			t.Errorf("Call(%q): err = %v, want ErrNotAllowed", method, err)
		}
	}
	select {
	case req := <-seen:
		t.Errorf("a refused request reached Herdr: %s", req.Method)
	default:
	}
}
