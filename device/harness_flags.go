package main

import (
	"errors"
	"os/exec"
	"strconv"
	"strings"
)

type harnessOptions struct {
	Permission string            `json:"permission_mode"`
	Approval   string            `json:"approval_policy"`
	Model      string            `json:"model"`
	Tier       string            `json:"service_tier"`
	Effort     string            `json:"reasoning_effort"`
	Network    bool              `json:"network_access"`
	Search     string            `json:"web_search"`
	Custom     map[string]string `json:"custom_options"`
}

func installedCodexOptions() bool {
	path, e := exec.LookPath("codex")
	if e != nil {
		return false
	}
	help, e := exec.Command(path, "exec", "--help").Output()
	if e != nil || !strings.Contains(string(help), "--sandbox") || !strings.Contains(string(help), "workspace-write") {
		return false
	}
	for _, policy := range []string{"never", "on-request", "untrusted"} {
		if exec.Command(path, "--ask-for-approval", policy, "exec", "--help").Run() != nil {
			return false
		}
	}
	return true
}

const nativeApprovalLimitation = "CLI refused native approval. A PTY can answer only a prompt the CLI actually reads. Review permissions or ask through the ATC bridge."

func blockedNativeApproval(s string) bool {
	s = strings.ToLower(s)
	for _, marker := range []string{"approval required", "approval request could not be", "approval prompts are disabled", "approval policy is never", "permission request denied", "failed to request approval", "approval is not supported", "approval requests failed before execution"} {
		if strings.Contains(s, marker) {
			return true
		}
	}
	return false
}
func installedClaudeOptions() bool {
	path, e := exec.LookPath("claude")
	if e != nil {
		return false
	}
	out, e := exec.Command(path, "--help").Output()
	if e != nil {
		return false
	}
	h := string(out)
	for _, flag := range []string{"--permission-mode", "acceptEdits", "bypassPermissions", "--permission-prompts", "--effort"} {
		if !strings.Contains(h, flag) {
			return false
		}
	}
	return true
}
func workerOptionFlags(p Profile, q launch) ([]string, error) {
	o := q.Options
	if o.Tier != "" && (p.Adapter != "codex" || !contains([]string{"standard", "fast"}, o.Tier)) {
		return nil, errors.New("unsupported service tier")
	}
	switch p.Adapter {
	case "codex":
		mode := map[string]string{"read_only": "read-only", "workspace_write": "workspace-write", "full_access": "danger-full-access"}[o.Permission]
		approval := map[string]string{"never": "never", "on_request": "on-request", "untrusted": "untrusted"}[o.Approval]
		if p.Executable != "codex" || mode == "" || approval == "" || len(o.Custom) != 0 ||
			!contains([]string{"disabled", "cached", "live"}, o.Search) ||
			o.Permission == "full_access" && !o.Network || o.Permission == "read_only" && o.Network {
			return nil, errors.New("unsupported Codex permission, approval, network or search combination")
		}
		args := []string{"--sandbox", mode, "--ask-for-approval", approval, "-c", "web_search=" + strconv.Quote(o.Search)}
		if o.Permission == "workspace_write" {
			args = append(args, "-c", "sandbox_workspace_write.network_access="+strconv.FormatBool(o.Network))
		}
		if o.Tier != "" {
			args = append(args, "-c", "service_tier="+strconv.Quote(o.Tier))
		}
		if o.Effort != "" {
			if !contains([]string{"low", "medium", "high", "xhigh"}, o.Effort) {
				return nil, errors.New("unsupported Codex reasoning effort")
			}
			args = append(args, "-c", "model_reasoning_effort="+strconv.Quote(o.Effort))
		}
		return args, nil
	case "claude":
		if p.Executable != "claude" || len(o.Custom) != 0 || o.Network || o.Search != "" ||
			(o.Approval != "" && o.Approval != "never") {
			return nil, errors.New("unsupported Claude launch option or approval relay")
		}
		mode := map[string]string{"default": "manual", "plan": "plan", "accept_edits": "acceptEdits", "dont_ask": "dontAsk", "full_access": "bypassPermissions"}[o.Permission]
		if mode == "" || q.Mode == "plan_first" && mode != "plan" {
			return nil, errors.New("unsupported Claude permission and plan combination")
		}
		args := []string{"--permission-mode", mode, "--permission-prompts", "none"}
		if o.Effort != "" {
			if !contains([]string{"low", "medium", "high", "xhigh", "max"}, o.Effort) {
				return nil, errors.New("unsupported Claude effort")
			}
			args = append(args, "--effort", o.Effort)
		}
		return args, nil
	case "custom":
		if o.Permission != "" || o.Approval != "" || o.Effort != "" || o.Search != "" || o.Network {
			return nil, errors.New("unsupported custom harness option")
		}
		for name, value := range o.Custom {
			if _, ok := p.Choices[name][value]; !ok {
				return nil, errors.New("custom option is not approved by owner profile")
			}
		}
		return nil, nil
	}
	return nil, errors.New("unsupported harness configuration")
}

func optionUnavailable(raw string) bool {
	text := strings.ToLower(raw)
	for _, marker := range []string{"model_not_found", "unsupported_model", "model is not supported", "unsupported model", "unsupported service tier", "unsupported reasoning effort", "invalid service tier", "invalid reasoning effort", "model unavailable"} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}
