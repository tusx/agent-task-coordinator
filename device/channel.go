package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"github.com/coder/websocket"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"time"
)

type Message struct {
	ID      string          `json:"id"`
	Type    string          `json:"type"`
	Task    string          `json:"task_id"`
	Run     string          `json:"run_id"`
	Seq     int             `json:"seq"`
	Payload json.RawMessage `json:"payload"`
}

func msg(kind string, r Message, p any) Message {
	return Message{ID: rand.Text(), Type: kind, Run: r.Run, Task: r.Task, Payload: encode(p)}
}

var queue = make(chan Message, 128)
var urgent = make(chan time.Time, 1)

func send(kind string, r Message, p any) { queue <- msg(kind, r, p) }

type Journal struct {
	Seen    map[string]bool
	Pending []Message
	Running map[string]Message
}

var state Journal
var mu sync.Mutex

func persist() { store("journal.json", state) }
func enqueue(m Message) {
	mu.Lock()
	defer mu.Unlock()
	if m.Type == "run_exited" || m.Type == "run_parked" {
		delete(state.Running, m.Run)
	}
	state.Pending = append(state.Pending, m)
	persist()
	if m.Type == "terminal_waiting" {
		select {
		case urgent <- time.Now():
		default:
		}
	}
}
func hello() Message {
	active := map[string]Profile{}
	read("profiles.json", &active)
	versions := map[string]string{}
	for id, p := range active {
		if _, e := exec.LookPath(p.Executable); e == nil {
			versions[id] = p.Version
		}
	}
	return msg("hello", Message{}, Map{"version": version, "active": versions, "available": available(), "harness_capabilities": Map{"codex_cli_options": codexCLIAvailable, "claude_stream": claudeProtocolAvailable, "home_relative_mkdir": true, "terminal": true}})
}

var codexCLIAvailable, claudeProtocolAvailable bool

func recoverRuns() {
	for _, r := range state.Running {
		enqueue(msg("run_exited", r, Map{"reason": "service restarted", "code": -1}))
	}
}
func serve() {
	codexCLIAvailable = installedCodexOptions()
	claudeProtocolAvailable = installedClaudeOptions()
	state = Journal{Seen: map[string]bool{}, Running: map[string]Message{}}
	read("journal.json", &state)
	recoverRuns()
	go func() {
		for m := range queue {
			enqueue(m)
		}
	}()
	for {
		if e := connect(); e != nil {
			fmt.Println("ATC disconnected. Retrying.")
		}
		time.Sleep(time.Second * 4)
	}
}
func connect() error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c, resp, e := websocket.Dial(ctx, "ws"+strings.TrimPrefix(config.URL, "http")+"/device/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + config.Key}}, HTTPClient: &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}})
	if e != nil {
		if resp != nil && (resp.StatusCode == 401 || resp.StatusCode == 403) {
			stopAll()
		}
		return e
	}
	defer c.CloseNow()
	c.SetReadLimit(2000000)
	incoming := make(chan Message)
	failed := make(chan error, 1)
	go func() {
		for {
			_, b, e := c.Read(ctx)
			if e != nil {
				failed <- e
				return
			}
			var m Message
			if json.Unmarshal(b, &m) != nil {
				failed <- fmt.Errorf("bad envelope")
				return
			}
			select {
			case incoming <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	seq, last := 0, 0
	sent := map[string]int{}
	write := func(m Message) error {
		seq++
		m.Seq = seq
		w, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		return c.Write(w, websocket.MessageText, encode(m))
	}
	if e := write(hello()); e != nil {
		return e
	}
	flushPending := func() error {
		mu.Lock()
		pending := append([]Message{}, state.Pending...)
		mu.Unlock()
		for _, m := range pending {
			if _, done := sent[m.ID]; done {
				continue
			}
			if e := write(m); e != nil {
				return e
			}
			sent[m.ID] = seq
		}
		return nil
	}
	lastProfiles := profileStamp()
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	heartbeat := time.NewTicker(time.Second * 30)
	defer heartbeat.Stop()
	heard := time.Now()
	for {
		select {
		case e := <-failed:
			if websocket.CloseStatus(e) == 4001 {
				stopAll()
			}
			return e
		case <-heartbeat.C:
			if time.Since(heard) > 90*time.Second {
				return fmt.Errorf("heartbeat")
			}
			if e := write(hello()); e != nil {
				return e
			}
		case <-urgent:
			// Flush immediately, preserving the order of run_started and the hint.
			if e := flushPending(); e != nil {
				return e
			}
		case <-tick.C:
			stamp := profileStamp()
			if stamp != lastProfiles {
				fresh := hello()
				if e := write(fresh); e != nil {
					return e
				}
				lastProfiles = stamp
			}
			if e := flushPending(); e != nil {
				return e
			}
		case m := <-incoming:
			if m.Seq != last+1 || m.ID == "" {
				return fmt.Errorf("sequence")
			}
			last = m.Seq
			heard = time.Now()
			if m.Type == "ack" {
				var a struct {
					Upto int `json:"upto_seq"`
				}
				json.Unmarshal(m.Payload, &a)
				mu.Lock()
				before := len(state.Pending)
				keep := state.Pending[:0]
				for _, p := range state.Pending {
					if n, ok := sent[p.ID]; ok && n <= a.Upto {
						delete(sent, p.ID)
					} else {
						keep = append(keep, p)
					}
				}
				state.Pending = keep
				if before != len(keep) {
					persist()
				}
				mu.Unlock()
				continue
			}
			if m.Type == "ping" {
				if e := write(msg("pong", m, Map{})); e != nil {
					return e
				}
				continue
			}
			if m.Type == "terminal_snapshot" || m.Type == "terminal_input" || m.Type == "terminal_line" {
				if e := write(msg("terminal_result", m, terminalCommand(m))); e != nil {
					return e
				}
				continue
			}
			mu.Lock()
			seen := state.Seen[m.ID]
			if !seen {
				state.Seen[m.ID] = true
				if m.Type == "launch_run" || m.Type == "resume_run" {
					state.Running[m.Run] = Message{Run: m.Run, Task: m.Task}
				}
				persist()
			}
			mu.Unlock()
			if !seen {
				handle(m)
			}
			if e := write(msg("ack", m, Map{"upto_seq": last})); e != nil {
				return e
			}
		}
	}
}
