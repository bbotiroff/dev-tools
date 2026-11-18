package socket_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestFromEnv_RequiresSocketPath(t *testing.T) {
	if _, err := herdr.FromEnv(func(string) string { return "" }); err == nil {
		t.Error("want an error when HERDR_SOCKET_PATH is unset")
	}
	client, err := herdr.FromEnv(func(key string) string {
		if key == "HERDR_SOCKET_PATH" {
			return "/tmp/herdr.sock"
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if client.SocketPath != "/tmp/herdr.sock" || client.Timeout <= 0 {
		t.Errorf("client = %+v", client)
	}
}
