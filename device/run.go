package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

type launch struct {
	Profile   string          `json:"profile_id"`
	Version   string          `json:"profile_version"`
	Model     string          `json:"model"`
	Mode      string          `json:"mode"`
	Dir       string          `json:"working_dir"`
	Options   *harnessOptions `json:"harness_options"`
	CreateDir bool            `json:"create_working_dir"`
	Prompt    string          `json:"prompt"`
	Resume    string          `json:"resume_session_id"`
	Ignore    bool            `json:"ignore_limits"`
}
type worker struct {
	cmd     *exec.Cmd
	term    *terminal
	stopped bool
	task    string
}

var jobs = map[string]*worker{}
var jobsMu sync.Mutex

func interrupt(w *worker, sig syscall.Signal) {
	w.stopped = true
	syscall.Kill(-w.cmd.Process.Pid, sig)
	time.AfterFunc(8*time.Second, func() {
		jobsMu.Lock()
		defer jobsMu.Unlock()
		for _, v := range jobs {
			if v == w {
				syscall.Kill(-w.cmd.Process.Pid, syscall.SIGKILL)
			}
		}
	})
}
func stopAll() {
	jobsMu.Lock()
	defer jobsMu.Unlock()
	for _, v := range jobs {
		interrupt(v, syscall.SIGTERM)
	}
}
func strict(b []byte, x any) bool {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	return d.Decode(x) == nil && d.Decode(new(any)) == io.EOF
}
func contains(list []string, k string) bool {
	for _, v := range list {
		if v == k {
			return true
		}
	}
	return false
}
func handle(m Message) {
	if m.Type == "check_harness" {
		send("harness_status", m, Map{"available": available()})
		return
	}
	if !safeID.MatchString(m.Run) || !safeID.MatchString(m.Task) {
		return
	}
	switch m.Type {
	case "launch_run", "resume_run":
		ready := make(chan struct{})
		go startWorker(m, ready)
		<-ready
	case "interrupt_run", "send_input":
		jobsMu.Lock()
		defer jobsMu.Unlock()
		if w := jobs[m.Run]; w != nil && w.task == m.Task {
			if m.Type == "interrupt_run" {
				sig := syscall.SIGINT
				if w.cmd.Env != nil && w.cmd.Env[0] == "ATC_INTERRUPT=SIGTERM" {
					sig = syscall.SIGTERM
				}
				interrupt(w, sig)
			} else {
				var p struct{ Text string }
				if strict(m.Payload, &p) && len(p.Text) < 64000 {
					go w.term.write(p.Text+"\r", p.Text)
				}
			}
		}
	case "request_logs":
		f, e := os.Open(filepath.Join(base, m.Run+".log"))
		if e != nil {
			send("log_content", m, Map{"text": "No local log retained"})
			return
		}
		defer f.Close()
		if st, e := f.Stat(); e == nil && st.Size() > 200000 {
			f.Seek(-200000, io.SeekEnd)
		}
		b, _ := io.ReadAll(io.LimitReader(f, 200000))
		send("log_content", m, Map{"text": string(b)})
	}
}
func options(p Profile, q launch, path string) []string {
	args := p.Args
	if q.Resume != "" {
		args = p.Resume
	}
	var result []string
	for _, a := range args {
		switch a {
		case "{options}":
			if q.Options != nil {
				allowed := p.Choices
				names := make([]string, 0, len(q.Options.Custom))
				for name := range q.Options.Custom {
					names = append(names, name)
				}
				sort.Strings(names)
				for _, name := range names {
					result = append(result, allowed[name][q.Options.Custom[name]]...)
				}
			}
		case "{bridge}":
			if !p.Bridge {
				continue
			}
			exe, _ := os.Executable()
			if p.Adapter == "claude" {
				c := Map{"mcpServers": Map{"atc": Map{"command": exe, "args": []string{"bridge", path}}}}
				result = append(result, "--mcp-config", string(encode(c)), "--allowedTools")
				for _, tool := range []string{"read_atc_guide", "get_task_brief", "list_tool_options", "request_tool", "ask_questions", "request_decision", "report_progress", "report_file", "report_finding", "report_complete", "report_failure"} {
					result = append(result, "mcp__atc__"+tool)
				}
			} else if p.Adapter == "codex" {
				result = append(result, "-c", fmt.Sprintf(`mcp_servers.atc={command=%q,args=["bridge",%q],enabled=true,default_tools_approval_mode="approve"}`, exe, path))
			} else {
				result = append(result, path)
			}
		case "{model}":
			if q.Model != "" {
				if p.Adapter == "claude" || p.Adapter == "codex" {
					result = append(result, "--model")
				}
				result = append(result, q.Model)
			}
		case "{plan}":
			if p.Adapter == "claude" && q.Mode == "plan_first" && p.Plan == "native" && q.Options == nil {
				result = append(result, "--permission-mode", "plan")
			}
		default:
			result = append(result, strings.NewReplacer("{prompt}", q.Prompt, "{model}", q.Model, "{session_id}", q.Resume, "{working_dir}", q.Dir, "{bridge}", path).Replace(a))
		}
	}
	return result
}

var eventLabel = regexp.MustCompile(`^[a-z_.]{1,40}$`)
var validSession = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$`)
var secrets = regexp.MustCompile(`(?i)(bearer\s+|sk-|api[_-]?key[=: ]+|token[=: ]+|password[=: ]+|secret[=: ]+)[^\s",}]+`)

func clean(s string, p Profile) string {
	if len(p.Executable) > 3 {
		s = strings.ReplaceAll(s, p.Executable, "[executable]")
	}
	for _, k := range p.Env {
		if val := os.Getenv(k); len(val) > 5 {
			s = strings.ReplaceAll(s, val, "[hidden]")
		}
	}
	if config.Key != "" {
		s = strings.ReplaceAll(s, config.Key, "[hidden]")
	}
	return secrets.ReplaceAllString(s, "[hidden]")
}
func execute(m Message) { startWorker(m, nil) }
func startWorker(m Message, ready chan struct{}) {
	// Dispatch the next input or interrupt only after process registration.
	defer func() {
		if ready != nil {
			close(ready)
		}
	}()

	exit := func(reason string) { send("run_exited", m, Map{"code": -1, "reason": reason}) }
	var q launch
	if !strict(m.Payload, &q) || !filepath.IsLocal(q.Dir) || len(q.Prompt) > 100000 || (q.Mode != "plan_first" && q.Mode != "harness_default") || ((m.Type == "resume_run") != (q.Resume != "")) {
		exit("validation")
		return
	}
	active := map[string]Profile{}
	read("profiles.json", &active)
	p, ok := active[q.Profile]
	if !ok || p.Version != q.Version || p.ID != q.Profile || p.Executable == "" || q.Model != "" && !contains(p.Models, q.Model) && !(q.Options != nil && len(p.Models) == 0 && (p.Adapter == "codex" || p.Adapter == "claude")) || q.Resume != "" && (!validSession.MatchString(q.Resume) || len(p.Resume) == 0) {
		exit("unavailable")
		return
	}
	if q.Model != "" && (p.Adapter != "custom" || q.Options != nil) {
		args := p.Args
		if q.Resume != "" {
			args = p.Resume
		}
		if !contains(args, "{model}") {
			exit("profile has no model argument slot")
			return
		}
	}
	root, e := os.OpenRoot(home)
	if e != nil {
		exit("home unavailable")
		return
	}
	defer root.Close()
	dir, e := openTaskDir(root, q.Dir, q.CreateDir)
	if e != nil {
		exit(e.Error())
		return
	}
	defer dir.Close()
	br := &Bridge{run: m}
	if p.Bridge {
		br, e = bridge(m)
		if e != nil {
			exit("bridge unavailable")
			return
		}
		defer br.listener.Close()
	}
	launchArgs := options(p, q, br.path)
	if q.Options != nil {
		extra, e := workerOptionFlags(p, q)
		if e != nil {
			exit(e.Error())
			return
		}
		launchArgs = append(extra, launchArgs...)
	}
	cmd := exec.Command(executableFor(p.Executable), launchArgs...)
	cmd.Dir = fmt.Sprintf("/proc/self/fd/%d", dir.Fd())

	cmd.Env = []string{"ATC_INTERRUPT=" + p.Interrupt, "TERM=xterm-256color"}
	for _, k := range append([]string{"HOME", "PATH", "USER", "LANG", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"}, p.Env...) {
		if val, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+val)
		}
	}
	term := &terminal{run: m, profile: p}
	w := &worker{cmd: cmd, term: term, task: m.Task}
	jobsMu.Lock()
	if jobs[m.Run] != nil {
		jobsMu.Unlock()
		exit("duplicate run")
		return
	}
	term.master, e = startPTY(cmd)
	if e != nil {
		jobsMu.Unlock()
		exit("launch failed")
		return
	}
	jobs[m.Run] = w
	jobsMu.Unlock()
	if ready != nil {
		close(ready)
		ready = nil
	}
	send("run_started", m, Map{"session_id": q.Resume, "model": ""})
	waited := make(chan struct{})
	go func() {
		cmd.Wait()
		term.Lock()
		term.ended = true
		term.Unlock()
		// A descendant may still hold the slave. Bound the final drain.
		term.master.SetReadDeadline(time.Now().Add(time.Second))
		close(waited)
	}()
	log, _ := os.OpenFile(filepath.Join(base, m.Run+".log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	var session, model, final string
	session = q.Resume
	limit, failed, nativeApprovalBlocked, unavailableOption := false, false, false, false
	scan := bufio.NewScanner(term)
	scan.Buffer(nil, 4000000)
	for scan.Scan() {
		raw := scan.Text()
		var event struct {
			Type, Result, Model string
			Session             string `json:"session_id"`
			Thread              string `json:"thread_id"`
			Error               bool   `json:"is_error"`
			Item                struct{ Type, Text string }
			Message             struct{ Model string }
		}
		json.Unmarshal(scan.Bytes(), &event)
		if p.Adapter != "custom" && eventLabel.MatchString(event.Type) {
			term.label(event.Type)
		}
		old := session
		if validSession.MatchString(event.Session) {
			session = event.Session
		} else if validSession.MatchString(event.Thread) {
			session = event.Thread
		}
		if event.Model != "" {
			model = event.Model
		}
		if event.Message.Model != "" {
			model = event.Message.Model
		}
		if session != old {
			send("run_started", m, Map{"session_id": session, "model": model})
		}
		if event.Type == "result" {
			final = event.Result
			failed = event.Error
		}
		if event.Item.Type == "agent_message" {
			final = event.Item.Text
		}
		if event.Type == "error" || event.Type == "turn.failed" {
			failed = true
			if p.Adapter != "custom" && (q.Model != "" || q.Options != nil) && optionUnavailable(raw) {
				unavailableOption = true
			}
		}
		if p.Adapter == "custom" {
			if _, fixed := wapArgs[p.Executable]; fixed && !p.Bridge {
				if len(final) < 40000 {
					final += raw + "\n"
				}
			} else {
				final = raw
			}
		}
		if (event.Type == "error" || event.Type == "turn.failed" || event.Type == "") &&
			p.Adapter != "custom" && blockedNativeApproval(raw) {
			nativeApprovalBlocked = true
		}
		if failed || event.Type == "" || event.Type == "error" || event.Type == "rate_limit_event" {
			for _, pattern := range p.Patterns {
				if strings.Contains(strings.ToLower(raw), strings.ToLower(pattern)) {
					limit = true
				}
			}
		}
		if log != nil {
			if st, err := log.Stat(); err == nil && st.Size() < 10000000 {
				// Never retain tool arguments, environment dumps or protocol setup data.
				if p.Adapter == "custom" {
					fmt.Fprintln(log, term.safe(raw))
				} else if event.Type == "result" || event.Item.Type == "agent_message" {
					fmt.Fprintln(log, term.safe(final))
				} else if eventLabel.MatchString(event.Type) {
					fmt.Fprintln(log, event.Type)
				}
			}
		}
	}
	if scan.Err() != nil {
		io.Copy(io.Discard, term)
		failed = true
	}
	<-waited
	term.master.Close()
	if log != nil {
		log.Close()
	}
	trim()
	jobsMu.Lock()
	delete(jobs, m.Run)
	stopped := w.stopped
	jobsMu.Unlock()
	terminal, pending := br.finish()
	code := cmd.ProcessState.ExitCode()
	var effort, tier string
	if p.Adapter == "codex" && session != "" {
		var observed string
		observed, effort, tier = codexTelemetry(session)
		if observed != "" {
			model = observed
		}
	}
	if len(final) > 40000 {
		final = final[:40000]
	}
	summary := Map{"terminal_snapshot": term.snapshot(), "code": code, "session_id": session, "model": model, "usage_limit": limit && (!q.Ignore || failed || code != 0)}
	summary["reasoning_effort"], summary["service_tier"] = effort, tier
	if stopped {
		summary["reason"] = "interrupted"
	} else if summary["usage_limit"] == true {
		summary["reason"] = "usage limit"
	} else if nativeApprovalBlocked && (failed || code != 0 || terminal == "report_failure" || terminal == "") {
		summary["reason"] = nativeApprovalLimitation
	} else if q.Model != "" && model != "" && q.Model != model {
		summary["reason"] = "provider used a different model from the exact model requested"
	} else if unavailableOption && (failed || code != 0) {
		summary["reason"] = "unsupported required worker setting"
	} else if failed || code != 0 {
		summary["reason"] = "worker failed"
		if q.Options != nil && p.Adapter == "codex" && q.Options.Approval != "never" {
			summary["reason"] = "Codex CLI failed. This mode may suppress native prompts. Check the terminal history and approval policy."
		}
	} else if terminal == "question_batch" && session != "" {
		pending["session_id"] = session
		pending["model"] = model
		pending["reasoning_effort"], pending["service_tier"] = effort, tier
		send("question_batch", m, pending)
		send("run_parked", m, summary)
		return
	} else if terminal == "question_batch" {
		summary["reason"] = "session unavailable"
	} else if terminal != "" {
		summary["report"] = pending
	} else if p.Bridge && q.Mode != "plan_first" {
		summary["reason"] = "bridge completion not received"
	} else {
		summary["text"] = term.safe(final)
	}
	send("run_exited", m, summary)
}

func codexTelemetry(session string) (model, effort, tier string) {
	// Read only configuration telemetry of the launched session, never other session content.
	if !validSession.MatchString(session) {
		return
	}
	dir := os.Getenv("CODEX_HOME")
	if dir == "" {
		dir = filepath.Join(home, ".codex")
	}
	paths, _ := filepath.Glob(filepath.Join(dir, "sessions/*/*/*/*-"+session+".jsonl"))
	if len(paths) != 1 {
		return
	}
	f, e := os.Open(paths[0])
	if e != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 4000000)

	for sc.Scan() {
		var e struct {
			Type    string
			Payload struct {
				Model, Effort string
				Tier          string `json:"service_tier"`
			}
		}
		if json.Unmarshal(sc.Bytes(), &e) == nil && e.Type == "turn_context" {
			model, effort, tier = e.Payload.Model, e.Payload.Effort, e.Payload.Tier
		}
	}
	return
}
func trim() {
	files, _ := filepath.Glob(filepath.Join(base, "run_*.log"))
	var list []os.FileInfo
	for _, f := range files {
		if s, e := os.Stat(f); e == nil {
			list = append(list, s)
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ModTime().After(list[j].ModTime()) })
	var size int64
	for _, s := range list {
		size += s.Size()
		if size > 100000000 {
			os.Remove(filepath.Join(base, s.Name()))
		}
	}
}
