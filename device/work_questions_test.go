package main

import (
	"strings"
	"testing"
)

func TestWorkQuestionGuidance(t *testing.T) {
	for _, tool := range catalog() {
		if tool["name"] == "ask_questions" {
			if !strings.Contains(tool["description"].(string), "Label | Project impact: brief effect | Maintenance: brief long-term tradeoff") {
				t.Fatal("missing plain-string choice guidance")
			}
			return
		}
	}
	t.Fatal("missing ask_questions")
}
