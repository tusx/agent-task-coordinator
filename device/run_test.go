package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLaunchBoundary(t *testing.T) {
	base = t.TempDir()
	home = t.TempDir()
	config.Key = "test-never-log"
	os.Symlink("/", filepath.Join(home, "escape"))
	p := Profile{ID: "prf_123", Version: "v_1", Executable: "/usr/bin/printf", Args: []string{"%s", "{prompt}"}, Models: []string{"small"}, Adapter: "custom"}
	store("profiles.json", map[string]Profile{p.ID: p})
	q := launch{Profile: p.ID, Version: p.Version, Model: "small", Dir: ".", Mode: "harness_default", Prompt: "$(printf danger); & | test-never-log"}
	m := Message{Type: "launch_run", Run: "run_0123456789abcdef0123456789abcdef"}
	for _, k := range []string{"command", "args", "executable", "profile_version", "model", "working_dir", "profile_id"} {
		var body Map
		if !strict(encode(q), &body) {
			t.Fatal("json")
		}
		body[k] = "escape"
		m.Payload = encode(body)
		execute(m)
		if (<-queue).Type != "run_exited" {
			t.Fatal(k)
		}
	}
	q.Dir = "../"
	m.Payload = encode(q)
	execute(m)
	if (<-queue).Type != "run_exited" {
		t.Fatal("escape")
	}
	q.Dir = "."
	m.Payload = encode(q)
	execute(m)
	if (<-queue).Type != "run_started" {
		t.Fatal("launch")
	}
	select {
	case end := <-queue:
		if end.Type != "run_exited" || !strings.Contains(string(end.Payload), "$(printf danger)") || strings.Contains(string(end.Payload), config.Key) {
			t.Fatal("literal execution or redaction")
		}
	case <-time.After(time.Second):
		t.Fatal("timeout")
	}
}
