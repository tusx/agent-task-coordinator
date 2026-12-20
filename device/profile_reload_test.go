package main

import (
	"strings"
	"testing"
)

func TestIdleProfileReload(t *testing.T) {
	prof := "prf_" + strings.Repeat("a", 32)
	before := "v_" + strings.Repeat("b", 32)
	after := "v_" + strings.Repeat("c", 32)
	old := Profile{ID: prof, Version: before, Name: "Codex", Executable: "codex", Adapter: "codex", Args: []string{"{model}", "{prompt}"}, Bridge: true}
	active := map[string]Profile{prof: old}
	updated := old
	updated.Version = after
	req := func(v Profile) []byte {
		return encode(Map{"id": "rel_" + strings.Repeat("d", 32), "profile_id": prof, "from": before, "to": after, "profile": v})
	}
	if _, p, ok := reloadProfile(req(updated), active, true); !ok || p.Version != after {
		t.Fatal("exact idle profile should load")
	}
	if _, _, ok := reloadProfile(req(updated), active, false); ok {
		t.Fatal("running worker was not protected")
	}
	execChange := updated
	execChange.Executable = "unexpected"
	if _, _, ok := reloadProfile(req(execChange), active, true); ok {
		t.Fatal("execution change was permitted")
	}
	argsChange := updated
	argsChange.Args = []string{"unexpected"}
	if _, _, ok := reloadProfile(req(argsChange), active, true); ok {
		t.Fatal("argument change was permitted")
	}
	if _, _, ok := reloadProfile(req(updated), map[string]Profile{}, true); ok {
		t.Fatal("first activation was not protected")
	}
}
