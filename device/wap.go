package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var wapArgs = map[string][]string{
	"agy":      {"--no-server", "--disable-slash-commands", "--print", "{prompt}"},
	"hermes":   {"chat", "--quiet", "--cli", "-q", "{prompt}"},
	"gemini":   {"--prompt", "{prompt}"},
	"opencode": {"run", "{prompt}"},
	"codex":    {"exec", "--json", "--skip-git-repo-check", "{bridge}", "{model}", "--", "{prompt}"},
	"claude":   {"-p", "--output-format", "stream-json", "--verbose", "{bridge}", "{model}", "{plan}", "--", "{prompt}"},
}

func executableFor(name string) string {
	if _, ok := wapArgs[name]; ok {
		if _, err := exec.LookPath(name); err != nil {
			path := filepath.Join(home, ".local", "bin", name)
			if _, err := exec.LookPath(path); err == nil {
				return path
			}
		}
	}
	return name
}

// Install only local command templates. Never execute a command from the web approval message.
func installWap(raw json.RawMessage, idle bool) (string, Profile, bool) {
	var r struct {
		ID               string
		ProfileID        string `json:"profile_id"`
		To, Name, Preset string
	}
	if !strict(raw, &r) || !idle || !safeID.MatchString(r.ID) || !safeID.MatchString(r.ProfileID) || !safeID.MatchString(r.To) || !regexp.MustCompile(`^[\pL\pN _.-]{1,80}$`).MatchString(r.Name) {
		return r.ID, Profile{}, false
	}
	args, known := wapArgs[r.Preset]
	if !known {
		return r.ID, Profile{}, false
	}
	if _, err := exec.LookPath(executableFor(r.Preset)); err != nil {
		return r.ID, Profile{}, false
	}
	p := Profile{ID: r.ProfileID, Name: r.Name, Version: r.To, Executable: r.Preset, Adapter: "custom", Interrupt: "SIGINT", Args: args, Resume: []string{}, Env: []string{}, Models: []string{}, Plan: "none", Patterns: []string{"rate_limit_error", "insufficient_quota", "out of credits"}}
	if r.Preset == "codex" || r.Preset == "claude" {
		p.Adapter = r.Preset
		p.Bridge = true
		p.Patterns = append([]string{"usage limit", "usage_limit"}, p.Patterns...)
		p.Plan = "emulated"
		p.Resume = []string{"exec", "resume", "--json", "--skip-git-repo-check", "{bridge}", "{model}", "--", "{session_id}", "{prompt}"}
		if p.Adapter == "claude" {
			p.Env = []string{"ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL"}
			p.Plan = "native"
			p.Resume = append([]string{"--resume", "{session_id}"}, args...)
		}
	}
	return r.ID, p, true
}

var authState sync.Map

func authSummary() Map {
	result := Map{}
	authState.Range(func(k, v any) bool { result[k.(string)] = v; return true })
	return result
}

// Only expose a coarse status, never CLI output or account identifiers.
func refreshHarnessAuth() {
	for {
		for _, key := range []string{"codex", "claude"} {
			args := []string{"login", "status"}
			if key == "claude" {
				args = []string{"auth", "status", "--json"}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			cmd := exec.CommandContext(ctx, executableFor(key), args...)
			cmd.Dir = home
			out, err := cmd.CombinedOutput()
			cancel()
			status := "unknown"
			if key == "codex" {
				if err == nil && strings.Contains(string(out), "Logged in") {
					status = "signed_in"
				} else if strings.Contains(string(out), "Not logged in") {
					status = "sign_in_required"
				}
			} else {
				var response struct {
					LoggedIn *bool `json:"loggedIn"`
				}
				if json.Unmarshal(out, &response) == nil && response.LoggedIn != nil {
					if *response.LoggedIn {
						status = "signed_in"
					} else {
						status = "sign_in_required"
					}
				}
			}
			authState.Store(key, status)
		}
		time.Sleep(3 * time.Minute)
	}
}
