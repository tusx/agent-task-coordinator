package main

import (
	"reflect"
	"testing"
)

func TestClaudeMappingsOffline(t *testing.T) {
	for v, w := range map[string]string{"default": "manual", "plan": "plan", "accept_edits": "acceptEdits", "dont_ask": "dontAsk", "full_access": "bypassPermissions"} {
		args, e := workerOptionFlags(Profile{Adapter: "claude", Executable: "claude"}, launch{Options: &harnessOptions{Permission: v, Approval: "never", Effort: "high"}})
		if e != nil || !reflect.DeepEqual(args, []string{"--permission-mode", w, "--permission-prompts", "none", "--effort", "high"}) {
			t.Fatalf("%s: %v, %v", v, args, e)
		}
	}
	if _, e := workerOptionFlags(Profile{Adapter: "claude", Executable: "claude"}, launch{Options: &harnessOptions{Permission: "plan", Approval: "on_request"}}); e == nil {
		t.Fatal("advertised approval relay that is not implemented")
	}
}
func TestCustomSelectsOnlyFixedArguments(t *testing.T) {
	p := Profile{Adapter: "custom", Args: []string{"{options}", "{prompt}"}, Choices: map[string]map[string][]string{"output": {"short": {"--brief"}}}}
	q := launch{Prompt: "demo", Options: &harnessOptions{Custom: map[string]string{"output": "short"}}}
	if _, e := workerOptionFlags(p, q); e != nil || !reflect.DeepEqual(options(p, q, ""), []string{"--brief", "demo"}) {
		t.Fatal("approved option not mapped")
	}
	q.Options.Custom["output"] = "--unapproved"
	if _, e := workerOptionFlags(p, q); e == nil {
		t.Fatal("accepted unapproved option")
	}
}

func TestCodexCLIStructuredFlags(t *testing.T) {
	for _, v := range []struct {
		mode, sandbox string
		network       bool
	}{
		{"read_only", "read-only", false}, {"workspace_write", "workspace-write", false}, {"full_access", "danger-full-access", true},
	} {
		for _, policy := range []string{"untrusted", "on_request", "never"} {
			o := &harnessOptions{Permission: v.mode, Approval: policy, Network: v.network, Search: "disabled", Effort: "medium"}
			a, e := workerOptionFlags(Profile{Adapter: "codex", Executable: "codex"}, launch{Options: o})
			if e != nil || len(a) < 6 || a[1] != v.sandbox {
				t.Fatalf("%s/%s: %v, %v", v.mode, policy, a, e)
			}
			if policy == "on_request" && a[3] != "on-request" {
				t.Fatal("wrong policy argument")
			}
		}
	}
	full := &harnessOptions{Permission: "full_access", Approval: "never", Network: false, Search: "disabled"}
	if args, err := workerOptionFlags(Profile{Adapter: "codex", Executable: "codex"}, launch{Options: full}); err == nil || len(args) != 0 {
		t.Fatalf("full access without network must not launch: %v, %v", args, err)
	}
	if !blockedNativeApproval("approval policy is never") || blockedNativeApproval("notes about approvals") {
		t.Fatal("native refusal recognition")
	}
	if _, e := workerOptionFlags(Profile{Adapter: "codex", Executable: "codex"}, launch{Options: &harnessOptions{Permission: "read_only", Approval: "never", Network: true, Search: "disabled"}}); e == nil {
		t.Fatal("unsupported explicit network elevation")
	}
}

func TestCodexProfileSpeed(t *testing.T) {
	p := Profile{Adapter: "codex", Executable: "codex"}
	for _, tier := range []string{"fast", "standard", "invalid"} {
		opts := &harnessOptions{Permission: "read_only", Approval: "never", Search: "disabled", Tier: tier}
		args, err := workerOptionFlags(p, launch{Options: opts})
		if tier == "invalid" {
			if err == nil {
				t.Fatal("accepted invalid tier")
			}
		} else if err != nil || !contains(args, "service_tier=\""+tier+"\"") {
			t.Fatalf("%v %v", args, err)
		}
	}
}
