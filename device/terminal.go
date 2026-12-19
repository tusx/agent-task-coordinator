package main

import (
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

var keyCodes = map[string]string{
	"enter": "\r", "escape": "\x1b", "tab": "\t", "backspace": "\x7f",
	"up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D", "ctrl_c": "\x03",
}
var controls = regexp.MustCompile("[\\x00-\\x1f\\x7f-\\x{9f}]")

type terminalInput struct {
	Text string   `json:"text"`
	Keys []string `json:"keys"`
}

func (p terminalInput) bytes() (string, bool) {
	if len(p.Text) > 4096 || controls.MatchString(p.Text) || len(p.Keys) > 32 {
		return "", false
	}
	v := p.Text
	for _, k := range p.Keys {
		c, ok := keyCodes[k]
		if !ok {
			return "", false
		}
		v += c
	}
	return v, v != ""
}

type terminal struct {
	sync.Mutex
	writeMu  sync.Mutex
	master   *os.File
	run      Message
	profile  Profile
	view     screen
	last     time.Time
	evidence string
	episode  int
	ended    bool
	// Machine streams are projected to safe event labels by the line parser.
	lineStarted, machine bool
	inputs               []string
	mask                 *strings.Replacer
}

func (t *terminal) display(v string) {
	t.view.feed(v)
	cue := t.view.evidence()
	// An erase and the redraw of an unchanged menu can arrive separately.
	if cue == "" && t.evidence != "" && strings.TrimSpace(rowText(&t.view.cells[t.view.y])) == "" && !strings.Contains(v, "\n") {
		return
	}
	if cue != "" && cue != t.evidence {
		t.episode++
		send("terminal_waiting", t.run, Map{"episode": t.episode, "evidence": cue})
	}
	t.evidence = cue
}
func (t *terminal) Read(b []byte) (int, error) {
	n, e := t.master.Read(b)
	if errors.Is(e, syscall.EIO) {
		e = io.EOF
	} // Linux slave closed
	if n == 0 {
		return n, e
	}
	t.Lock()
	defer t.Unlock()
	t.last = time.Now().UTC()
	v := string(b[:n])
	if t.profile.Adapter == "custom" {
		t.display(v)
		return n, e
	}
	for v != "" {
		line, rest, done := strings.Cut(v, "\n")
		if !t.lineStarted {
			probe := strings.TrimSpace(line)
			t.lineStarted = probe != ""
			t.machine = strings.HasPrefix(probe, "{")
		}
		if !t.machine {
			if done {
				line += "\n"
			}
			t.display(line)
		}
		if done {
			t.lineStarted = false
			t.machine = false
		}
		v = rest
	}
	return n, e
}
func (t *terminal) label(label string) {
	t.Lock()
	defer t.Unlock()
	t.display(label + "\r\n")
}

var credentials = regexp.MustCompile(`(?i)(?:bearer\s+|(?:authorization|cookie|api[_-]?key|password|token|secret)["']?\s*[:=]\s*["']?)[^\n]+|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)[a-zA-Z0-9_.-]{6,}`)

func (t *terminal) redact(s string) string {
	s = clean(credentials.ReplaceAllString(s, "[hidden]"), t.profile)
	if len(t.inputs) > 0 {
		if t.mask == nil {
			t.mask = strings.NewReplacer(t.inputs...)
		}
		s = t.mask.Replace(s)
	}
	return s
}
func (t *terminal) safe(s string) string {
	t.Lock()
	defer t.Unlock()
	if t.profile.Adapter == "custom" && (promptCue.MatchString(s) || strings.ContainsAny(s, "\x1b\r")) {
		return "[terminal output omitted]"
	}
	return t.redact(s)
}

// Treat full-width rows as a potential soft wrap. If a credential or input
// spans rows, suppress the entire logical line including continuation text.
func (t *terminal) render(s string) string {
	lines := strings.Split(s, "\n")
	for i := 0; i < len(lines); {
		end := i + 1
		for end < len(lines) && utf8.RuneCountInString(lines[end-1]) == cols {
			end++
		}
		if end > i+1 {
			joined := strings.Join(lines[i:end], "")
			if t.redact(joined) != joined {
				for j := i; j < end; j++ {
					lines[j] = "[hidden]"
				}
			}
		} else {
			lines[i] = t.redact(lines[i])
		}
		i = end
	}
	return bounded(strings.Join(lines, "\n"))
}
func (t *terminal) snapshot() Map {
	t.Lock()
	defer t.Unlock()
	now := time.Now().UTC()
	state := "running"
	if t.ended {
		state = "exited"
	}
	var last any
	if !t.last.IsZero() {
		last = t.last
	}
	return Map{"snapshot_at": now, "last_output_at": last, "rows": rows, "columns": cols, "process_state": state,
		"idle": !t.last.IsZero() && now.Sub(t.last) >= 10*time.Second, "possibly_waiting": !t.ended && t.evidence != "",
		"screen": t.render(t.view.text()), "tail": t.render(string(t.view.tail) + rowText(&t.view.cells[t.view.y]))}
}
func (t *terminal) write(v, text string) string {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	t.Lock()
	if t.ended {
		t.Unlock()
		return "finished"
	}
	if text != "" {
		if len(t.inputs) >= 256 {
			t.Unlock()
			return "input_limit"
		}
		t.inputs = append(t.inputs, text, "[input]")
		t.mask = nil
	}
	t.Unlock()
	if t.master.SetWriteDeadline(time.Now().Add(time.Second)) != nil {
		return "write_failed"
	}
	n, e := io.WriteString(t.master, v)
	if e != nil || n != len(v) {
		return "delivery_unknown"
	}
	return "written"
}

// Commands are scoped to the current socket. Never journal or retry keystrokes.
func terminalCommand(m Message) Map {
	reply := Map{"request_id": m.ID, "outcome": "finished"}
	jobsMu.Lock()
	w := jobs[m.Run]
	live := w != nil && w.task == m.Task && !w.stopped
	jobsMu.Unlock()
	if !live {
		return reply
	}
	if m.Type == "terminal_snapshot" {
		reply["snapshot"] = w.term.snapshot()
		reply["outcome"] = "captured"
	} else {
		var p terminalInput
		reply["outcome"] = "invalid_input"
		if strict(m.Payload, &p) {
			if m.Type == "terminal_line" && len(p.Text) > 0 && len(p.Text) < 64000 {
				reply["outcome"] = w.term.write(p.Text+"\r", p.Text)
			} else if v, ok := p.bytes(); ok {
				reply["outcome"] = w.term.write(v, p.Text)
			}
		}
	}
	return reply
}
