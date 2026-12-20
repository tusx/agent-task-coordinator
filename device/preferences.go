package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Only an exact owner-pinned file may supply preferences. Never transmit its text.
var preferenceLine = regexp.MustCompile(`^ATC (model|reasoning_effort|service_tier): ([a-zA-Z0-9][a-zA-Z0-9_.:/\[\]-]{0,127})$`)
var codingPreference = regexp.MustCompile("^For [^,]+, use [^(]+[(]\x60([a-zA-Z0-9_.-]+)\x60[)], ([a-z]+) reasoning, (Fast|Standard)( [(]2x[)])? speed( in Codex CLI | [(]planning profile[)])")

func agentPreferences(root string, profiles map[string]Profile) Map {
	result := Map{}
	for id, p := range profiles {
		entries := Map{}
		for dir, digest := range p.Trusted {
			if !filepath.IsLocal(dir) {
				continue
			}
			pref := readPreferences(root, dir, digest)
			if pref != nil {
				entries[dir] = pref
			}
		}
		if len(entries) > 0 {
			result[id] = entries
		}
	}
	return result
}
func readPreferences(root, dir, digest string) Map {
	r, err := os.OpenRoot(root)
	if err != nil {
		return nil
	}
	defer r.Close()
	path := filepath.Join(dir, "AGENTS.md")
	info, err := r.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	f, err := r.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 262145))
	if err != nil || len(data) > 262144 || fmt.Sprintf("%x", sha256.Sum256(data)) != digest {
		return nil
	}
	values := Map{"digest": digest}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if m := preferenceLine.FindStringSubmatch(line); m != nil {
			if _, dup := values[m[1]]; dup {
				return nil
			}
			values[m[1]] = m[2]
		} else if m := codingPreference.FindStringSubmatch(line); m != nil {
			if len(values) != 1 {
				return nil
			}
			values["model"], values["reasoning_effort"], values["service_tier"] = m[1], m[2], strings.ToLower(m[3])
		} else if strings.HasPrefix(line, "ATC model:") || strings.HasPrefix(line, "ATC reasoning_effort:") || strings.HasPrefix(line, "ATC service_tier:") {
			return nil
		}
	}
	return values
}
