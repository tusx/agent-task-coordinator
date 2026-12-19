package main

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"
)

func client() {
	if len(os.Args) != 3 {
		return
	}
	c, e := net.DialTimeout("unix", os.Args[2], 3*time.Second)
	if e != nil {
		return
	}
	defer c.Close()
	go func() { io.Copy(c, os.Stdin); c.(*net.UnixConn).CloseWrite() }()
	io.Copy(os.Stdout, c)
}

var defs = map[string][]string{
	"report_progress": {"summary", "next_step"}, "report_finding": {"summary", "detail"}, "report_file": {"path", "description"},
	"ask_questions": {"questions"}, "request_decision": {"question", "options"}, "report_complete": {"summary", "file_paths"}, "report_failure": {"reason", "detail"},
}

func shape(props Map, required string) Map {
	return Map{"type": "object", "properties": props, "required": []string{required}, "additionalProperties": false}
}
func catalog() []Map {
	text := Map{"type": "string", "minLength": 1, "maxLength": 16000}
	array := Map{"type": "array", "items": text}
	var list []Map
	for k, keys := range defs {
		props := Map{}
		for _, p := range keys {
			props[p] = text
		}
		if k == "ask_questions" {
			props["questions"] = Map{"type": "array", "minItems": 1, "maxItems": 30, "items": shape(Map{"text": text, "options": array, "required": Map{"type": "boolean"}}, "text")}
		}
		if k == "request_decision" {
			props["options"] = array
		}
		if k == "report_complete" {
			props["file_paths"] = array
		}
		list = append(list, Map{"name": k, "description": "ATC " + k, "inputSchema": shape(props, keys[0])})
	}
	return list
}

type Bridge struct {
	sync.Mutex
	listener net.Listener
	path     string
	run      Message
	terminal string
	pending  Map
	closed   bool
}

func bridge(run Message) (*Bridge, error) {
	path := filepath.Join(base, "s-"+rand.Text()[:14])
	l, e := net.Listen("unix", path)
	if e != nil {
		return nil, e
	}
	b := &Bridge{listener: l, path: path, run: run}
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			go b.poll(c)
		}
	}()
	return b, nil
}
func (b *Bridge) poll(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(24 * time.Hour))
	scan := bufio.NewScanner(c)
	scan.Buffer(nil, 256000)
	enc := json.NewEncoder(c)
	for scan.Scan() {
		var q struct {
			ID     any
			Method string
			Params struct {
				Name            string
				Arguments       Map
				ProtocolVersion string
			}
		}
		if json.Unmarshal(scan.Bytes(), &q) != nil || q.ID == nil {
			continue
		}
		out := Map{"jsonrpc": "2.0", "id": q.ID}
		result := Map{}
		switch q.Method {
		case "initialize":
			result = Map{"protocolVersion": q.Params.ProtocolVersion, "capabilities": Map{"tools": Map{}}, "serverInfo": Map{"name": "atc", "version": version}}
		case "tools/list":
			result = Map{"tools": catalog()}
		case "tools/call":
			msg, ok := b.call(q.Params.Name, q.Params.Arguments)
			result = Map{"isError": !ok, "content": []Map{{"type": "text", "text": msg}}}
		case "ping":
		default:
			out["error"] = Map{"code": -32601, "message": "Unknown method"}
		}
		if out["error"] == nil {
			out["result"] = result
		}
		if enc.Encode(out) != nil {
			return
		}
	}
}
func (b *Bridge) call(name string, args Map) (string, bool) {
	b.Lock()
	defer b.Unlock()
	keys := defs[name]
	if len(keys) == 0 || b.closed || b.terminal != "" || len(encode(args)) > 64000 {
		return "Unavailable", false
	}
	for k := range args {
		if !contains(keys, k) {
			return "Unknown field", false
		}
	}
	if name == "ask_questions" {
		qs, ok := args["questions"].([]any)
		if !ok || len(qs) < 1 || len(qs) > 30 {
			return "Provide questions", false
		}
		for _, q := range qs {
			v, _ := q.(map[string]any)
			s, _ := v["text"].(string)
			if s == "" {
				return "Include question text", false
			}
		}
	} else if s, ok := args[keys[0]].(string); !ok || s == "" {
		return "Missing text", false
	}
	payload := Map{"tool": name, "arguments": args}
	switch name {
	case "ask_questions", "request_decision":
		b.terminal = "question_batch"
		b.pending = payload
		return "Parked. End your turn now. Answers will arrive on session resume.", true
	case "report_complete", "report_failure":
		b.terminal = name
		b.pending = payload
	default:
		send("run_output", b.run, payload)
	}
	return fmt.Sprintf("ATC accepted %s", name), true
}
func (b *Bridge) finish() (string, Map) {
	b.Lock()
	defer b.Unlock()
	b.closed = true
	if b.listener != nil {
		b.listener.Close()
	}
	return b.terminal, b.pending
}
