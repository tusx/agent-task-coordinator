package main

import (
	"encoding/json"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func TestHeartbeatReportsOnlyKnownRunningHarnesses(t *testing.T) {
	running := "run_" + strings.Repeat("a", 32)
	ended := "run_" + strings.Repeat("b", 32)
	child := exec.Command("sleep", "5")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if child.ProcessState == nil {
			_ = child.Process.Kill()
			_ = child.Wait()
		}
	})
	jobsMu.Lock()
	original := jobs
	instance := &terminal{}
	jobs = map[string]*worker{
		running: {cmd: child, term: instance},
		ended:   {term: &terminal{ended: true}},
	}
	jobsMu.Unlock()
	t.Cleanup(func() {
		jobsMu.Lock()
		jobs = original
		jobsMu.Unlock()
	})
	read := func() []string {
		var wire struct {
			Runs []string `json:"harness_runs"`
		}
		if err := json.Unmarshal(hello().Payload, &wire); err != nil {
			t.Fatal(err)
		}
		return wire.Runs
	}
	if got := read(); !reflect.DeepEqual(got, []string{running}) {
		t.Fatalf("only actual active harness should appear, got %v", got)
	}
	_ = child.Process.Kill()
	_ = child.Wait()
	instance.Lock()
	instance.ended = true
	instance.Unlock()
	if got := read(); got == nil || len(got) != 0 {
		t.Fatalf("confirmed empty inventory must not be unknown, got %#v", got)
	}
	jobsMu.Lock()
	jobs["malformed"] = &worker{term: &terminal{}}
	jobsMu.Unlock()
	if got := read(); got != nil {
		t.Fatalf("invalid inventory should be unknown, got %v", got)
	}
}
