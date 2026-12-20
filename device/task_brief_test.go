package main

import "testing"

func TestTaskBriefScope(t *testing.T) {
	for _, tool := range catalog() {
		if tool["name"] != "get_task_brief" {
			continue
		}
		schema := tool["inputSchema"].(Map)
		if schema["additionalProperties"] != false || len(schema["properties"].(Map)) != 0 {
			t.Fatal("brief must not accept a caller-selected task")
		}
		b := &Bridge{}
		if _, ok := b.call("get_task_brief", Map{"task_id": "other"}); ok {
			t.Fatal("accepted task override")
		}
		b.closed = true
		if _, ok := b.call("get_task_brief", nil); ok {
			t.Fatal("accepted closed run")
		}
		return
	}
	t.Fatal("missing worker brief")
}
