package api_test

import (
	"reflect"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/herdr"
)

func TestClient_PaneProcesses_DecodesTheProcessesOfAPane(t *testing.T) {
	client, seen := apiClient(t, map[string]string{
		"pane.process_info": `{"type":"pane_process_info","process_info":{"pane_id":"w3:p2","foreground_processes":[
			{"pid":10,"name":"review-me","argv":["./bin/review-me","pane"],"cwd":"/plugin"},
			{"pid":11,"name":"node","argv0":"npm exec"}]}}`,
	})

	processes, err := client.PaneProcesses("w3:p2")
	if err != nil {
		t.Fatal(err)
	}
	want := []herdr.Process{
		{PID: 10, Name: "review-me", Argv: []string{"./bin/review-me", "pane"}, Cwd: "/plugin"},
		{PID: 11, Name: "node", Argv0: "npm exec"},
	}
	if !reflect.DeepEqual(processes, want) {
		t.Errorf("processes = %+v\nwant       %+v", processes, want)
	}
	if req := <-seen; params(t, req)["pane_id"] != "w3:p2" {
		t.Errorf("params = %s", req.Params)
	}
}

// While a commit runs the pane follows each program by its process id, and
// names one Herdr gives no argv for by argv0, which is then its command line.
func TestClient_PaneProcesses_ReadsEachProcessID(t *testing.T) {
	client, _ := apiClient(t, map[string]string{
		"pane.process_info": `{"type":"pane_process_info","process_info":{"pane_id":"w3:p2","foreground_processes":[
			{"pid":26825,"name":"bash","argv":["/bin/sh",".git/hooks/pre-commit"],"argv0":"/bin/sh"},
			{"pid":21353,"name":"node","argv0":"npm exec prisma@7.10.1 mcp"}]}}`,
	})

	processes, err := client.PaneProcesses("w3:p2")
	if err != nil {
		t.Fatal(err)
	}
	if len(processes) != 2 || processes[0].PID != 26825 || processes[1].PID != 21353 {
		t.Fatalf("processes = %+v, want each one's pid", processes)
	}
	if processes[1].Argv0 != "npm exec prisma@7.10.1 mcp" {
		t.Errorf("argv0 = %q, want the command line Herdr gave", processes[1].Argv0)
	}
}
