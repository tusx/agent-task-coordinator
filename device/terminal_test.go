package main

import (
	"strings"
	"testing"
	"time"
)

func TestScreen(t *testing.T) {
	var s screen
	s.feed("\x1b[31mspinner /\r\x1b[2")
	s.feed("Kone\x1b[0m\r\ntwo\x1b[A\rONE\x1b[B\r\x1b[Kthre\xc3")
	s.feed("\xa9\x1b]52;c;secret\x1b\\")
	if got := s.text(); got != "ONE\nthreé" {
		t.Fatal(got)
	}
	s.feed("\x1b[?1049h\x1b[2;3Hmenu\x1b[1D!")
	if got := s.text(); got != "\n  men!" {
		t.Fatal(got)
	}
	s.feed("\x1b[?1049l")
	if got := s.text(); got != "ONE\nthreé" {
		t.Fatal(got)
	}
	s.feed(strings.Repeat("a long string of data printed repeatedly\n", 2000))
	if len(s.tail) > 2*tailLimit || len(bounded(string(s.tail))) > tailLimit || strings.Contains(s.text(), "ONE") {
		t.Fatal("scroll/retention")
	}
}
func TestKeys(t *testing.T) {
	p := terminalInput{" hi ", []string{"enter", "escape", "tab", "backspace", "up", "down", "left", "right", "ctrl_c"}}
	if v, ok := p.bytes(); !ok || v != " hi \r\x1b\t\x7f\x1b[A\x1b[B\x1b[D\x1b[C\x03" {
		t.Fatalf("%q", v)
	}
	for _, bad := range []terminalInput{{}, {Keys: []string{"shell"}}, {Text: "hi\x1b"}, {Text: strings.Repeat("a", 4097)}} {
		if _, ok := bad.bytes(); ok {
			t.Fatal("accepted invalid input")
		}
	}
}
func nextMessage(t *testing.T) Message {
	t.Helper()
	select {
	case m := <-queue:
		return m
	case <-time.After(4 * time.Second):
		t.Fatal("message timeout")
	}
	return Message{}
}
func TestWaitingEpisodes(t *testing.T) {
	term := terminal{profile: Profile{Adapter: "custom"}}
	term.display("password=private\r\nAllow? [y/n]")
	if m := nextMessage(t); m.Type != "terminal_waiting" || strings.Contains(string(m.Payload), "private") {
		t.Fatal(m.Type)
	}
	term.display("\r\x1b[K")
	term.display("Allow? [y/n]")
	term.display("\r\x1b[Kworking")
	term.display("\r\x1b[K")
	term.display("Allow? [y/n]")
	if m := nextMessage(t); !strings.Contains(string(m.Payload), "\"episode\":2") || len(queue) != 0 {
		t.Fatal(string(m.Payload))
	}
	term.display("\r\x1b[KEnter to confirm")
	if m := nextMessage(t); !strings.Contains(string(m.Payload), "menu") {
		t.Fatal(m.Type)
	}
	if strings.Contains(string(encode(term.snapshot())), "private") {
		t.Fatal("unmasked")
	}
}
func TestWrappedSecrets(t *testing.T) {
	term := terminal{profile: Profile{Adapter: "custom"}}
	term.display(strings.Repeat("x", 115) + "token=do-not-log\r\n")
	if strings.Contains(string(encode(term.snapshot())), "do-not-log") {
		t.Fatal("wrapped secret")
	}
}
func TestIsolatedTerminalRuns(t *testing.T) {
	home = t.TempDir()
	base = t.TempDir()
	p := Profile{ID: "prf_1", Version: "v_1", Executable: "/bin/sh", Adapter: "custom",
		Args: []string{"-c", "test -t 0 && test -t 1 && test -t 2 || exit 9; stty size; printf '%s [y/n]' \"$1\"; read -r answer; test \"$answer\" = \"$1\" && echo success || exit 8", "fixture", "{prompt}"}}
	store("profiles.json", map[string]Profile{p.ID: p})
	start := func(c string) Message {
		m := Message{Task: "tsk_" + strings.Repeat(c, 32), Run: "run_" + strings.Repeat(c, 32), Type: "launch_run", Payload: encode(launch{Profile: p.ID, Version: p.Version, Dir: ".", Mode: "harness_default", Prompt: "value" + c})}
		handle(m)
		for _, kind := range []string{"run_started", "terminal_waiting"} {
			if event := nextMessage(t); event.Type != kind || event.Run != m.Run {
				t.Fatalf("expected %s got %s %s", kind, event.Type, event.Payload)
			}
		}
		return m
	}
	cancel := start("c")
	cancel.Type = "interrupt_run"
	handle(cancel)
	if end := nextMessage(t); end.Type != "run_exited" || !strings.Contains(string(end.Payload), "interrupted") {
		t.Fatal("interrupt")
	}
	a := start("a")
	b := start("b")
	wrong := a
	wrong.Type = "terminal_input"
	wrong.Task = b.Task
	if terminalCommand(wrong)["outcome"] != "finished" {
		t.Fatal("mismatched task")
	}
	for _, m := range []Message{a, b} {
		m.Type = "terminal_snapshot"
		v := terminalCommand(m)["snapshot"].(Map)
		wanted := "value" + m.Run[4:5]
		if v["screen"] != "36 120\n"+wanted+" [y/n]" || v["possibly_waiting"] != true {
			t.Fatal(v)
		}
		m.Type = "terminal_input"
		m.Payload = encode(terminalInput{wanted, []string{"enter"}})
		if r := terminalCommand(m); r["outcome"] != "written" {
			t.Fatal(r)
		}
		end := nextMessage(t)
		if end.Type != "run_exited" || end.Run != m.Run || !strings.Contains(string(end.Payload), "success") || strings.Contains(string(end.Payload), wanted) {
			t.Fatalf("%s %s", end.Type, end.Payload)
		}
		if terminalCommand(m)["outcome"] != "finished" {
			t.Fatal("sent to dead PTY")
		}
	}
}

func TestMachineOutputAndRestart(t *testing.T) {
	home, base = t.TempDir(), t.TempDir()
	p := Profile{ID: "prf_1", Version: "v_1", Executable: "/bin/sh", Adapter: "codex",
		Args: []string{"-c", `printf '%s\n' '{"type":"thread.started","thread_id":"fixture"}' '{"type":"item.completed","item":{"type":"command_execution","command":"private-argument"}}' '{"type":"item.completed","item":{"type":"agent_message","text":"test result"}}'`}}
	store("profiles.json", map[string]Profile{p.ID: p})
	m := Message{Task: "tsk_" + strings.Repeat("a", 32), Run: "run_" + strings.Repeat("d", 32), Type: "launch_run", Payload: encode(launch{Profile: p.ID, Version: p.Version, Dir: ".", Mode: "harness_default"})}
	execute(m)
	if nextMessage(t).Type != "run_started" || !strings.Contains(string(nextMessage(t).Payload), "fixture") {
		t.Fatal("lost CLI session")
	}
	end := nextMessage(t)
	if end.Type != "run_exited" || strings.Contains(string(end.Payload), "private-argument") || !strings.Contains(string(end.Payload), "test result") || !strings.Contains(string(end.Payload), "item.completed") {
		t.Fatal("CLI output projection")
	}
	state = Journal{Running: map[string]Message{m.Run: {Run: m.Run, Task: m.Task}}}
	recoverRuns()
	if len(state.Running) != 0 || len(state.Pending) != 1 || !strings.Contains(string(state.Pending[0].Payload), "service restarted") {
		t.Fatal("lost restart failure")
	}
}
