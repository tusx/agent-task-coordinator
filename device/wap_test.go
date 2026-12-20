package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestWAPCommands(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("PATH", tmp)
	for name := range wapArgs {
		if err := os.WriteFile(filepath.Join(tmp, name), []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
			t.Fatal(err)
		}
		q := Map{"id": "rel_00000000000000000000000000000000", "profile_id": "prf_00000000000000000000000000000000", "to": "v_00000000000000000000000000000000", "preset": name, "name": "Demo"}
		_, v, ok := installWap(encode(q), true)
		if !ok || v.Executable != name || !reflect.DeepEqual(v.Args, wapArgs[name]) || !contains(v.Args, "{prompt}") {
			t.Fatalf("preset %s", name)
		}
		if _, _, ok = installWap(encode(q), false); ok {
			t.Fatal("busy")
		}
		q["args"] = []string{"extra"}
		if _, _, ok = installWap(encode(q), true); ok {
			t.Fatal("arbitrary arguments")
		}
		delete(q, "args")
		q["preset"] = "sh"
		if _, _, ok = installWap(encode(q), true); ok {
			t.Fatal("unknown preset")
		}
	}
}
