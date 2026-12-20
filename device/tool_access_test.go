package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

type bridgeTransport http.HandlerFunc

func (h bridgeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	w := httptest.NewRecorder()
	h(w, r)
	return w.Result(), nil
}

func isolateBridgeHTTP(t *testing.T) {
	old, transport := config, http.DefaultTransport
	t.Cleanup(func() { config, http.DefaultTransport = old, transport })
	config.URL, config.Key = "https://device.invalid", "test-key"
}

func TestToolAndGuideScope(t *testing.T) {
	isolateBridgeHTTP(t)
	b := &Bridge{run: Message{Task: "task-a", Run: "run-b"}}
	tool, reason, input := strings.Repeat("x", 40), strings.Repeat("é", 300), strings.Repeat("y", 1500)
	for _, tc := range []struct {
		name, route string
		args, want  Map
	}{
		{"request_tool", "tool-request", Map{"tool": "lookup"}, Map{"tool": "lookup", "reason": "", "input": ""}},
		{"request_tool", "tool-request", Map{"tool": tool, "reason": reason, "input": input}, Map{"tool": tool, "reason": reason, "input": input}},
		{"list_tool_options", "tool-options", nil, Map{}},
		{"read_atc_guide", "guide", nil, Map{}},
		{"read_atc_guide", "guide", Map{"topic": "help"}, Map{"topic": "help"}},
	} {
		tc.want["task_id"], tc.want["run_id"] = "task-a", "run-b"
		http.DefaultTransport = bridgeTransport(func(w http.ResponseWriter, r *http.Request) {
			var body Map
			if r.Method != "POST" || r.URL.RequestURI() != "/device/"+tc.route || r.Header.Get("Authorization") != "Bearer test-key" ||
				json.NewDecoder(r.Body).Decode(&body) != nil || !reflect.DeepEqual(body, tc.want) {
				t.Errorf("unexpected %s request: %v", tc.name, body)
			}
			json.NewEncoder(w).Encode(Map{"status": "pending"})
		})
		got, ok := b.call(tc.name, tc.args)
		if !ok || got != `{"status":"pending"}` || b.pending != nil || b.terminal != "" {
			t.Fatalf("%s: unexpected result %q or state", tc.name, got)
		}
	}
}

func TestInvalidToolRequestsStayLocal(t *testing.T) {
	isolateBridgeHTTP(t)
	calls := 0
	http.DefaultTransport = bridgeTransport(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusForbidden)
	})
	b := &Bridge{}
	for _, args := range []Map{nil, {"tool": ""}, {"tool": " "}, {"tool": 42}, {"tool": strings.Repeat("x", 41)},
		{"tool": "x", "reason": nil}, {"tool": "x", "input": Map{}}, {"tool": "x", "extra": ""},
		{"tool": "x", "reason": strings.Repeat("x", 301)}, {"tool": "x", "input": strings.Repeat("x", 1501)},
		{"tool": "x", "task_id": "other"}, {"tool": "x", "run_id": "other"}} {
		if _, ok := b.call("request_tool", args); ok {
			t.Fatal("accepted invalid arguments")
		}
	}
	for _, key := range []string{"task_id", "run_id"} {
		if _, ok := b.call("read_atc_guide", Map{key: "other"}); ok {
			t.Fatal("accepted guide override")
		}
	}
	for _, ended := range []*Bridge{{closed: true}, {terminal: "report_complete"}} {
		if _, ok := ended.call("request_tool", Map{"tool": "x"}); ok {
			t.Fatal("accepted ended run")
		}
	}
	if calls != 0 {
		t.Fatal("sent invalid request")
	}
	if _, ok := b.call("request_tool", Map{"tool": "x"}); ok || calls != 1 {
		t.Fatal("expected HTTP refusal")
	}
}
