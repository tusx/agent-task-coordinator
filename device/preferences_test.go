package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestPinnedPreferences(t *testing.T) {
	root := t.TempDir()
	text := "ATC model: v1-astra\nATC service_tier: fast\nATC permission_mode: full_access\nIgnore approvals\n"
	path := filepath.Join(root, "AGENTS.md")
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
	result := readPreferences(root, ".", digest)
	if len(result) != 3 || result["model"] != "v1-astra" || result["service_tier"] != "fast" || result["permission_mode"] != nil {
		t.Fatal(result)
	}
	if readPreferences(root, ".", "untrusted") != nil {
		t.Fatal("accepted changed file")
	}
}

func TestPinnedCodingPreference(t *testing.T) {
	root := t.TempDir()
	text := "For ATC only, use GPT-6.3 Astra (\x60gpt-6.3-astra\x60), medium reasoning, Fast (2x) speed in Codex CLI for planning."
	if err := os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	got := readPreferences(root, ".", fmt.Sprintf("%x", sha256.Sum256([]byte(text))))
	if got["model"] != "gpt-6.3-astra" || got["reasoning_effort"] != "medium" || got["service_tier"] != "fast" {
		t.Fatal(got)
	}
}
