package main

import "sort"

// Bounded metadata only. Never truncate (truncation could look like an exit).
func harnessRunIDs() []string {
	type entry struct {
		id string
		w  *worker
	}
	jobsMu.Lock()
	if len(jobs) > 256 {
		jobsMu.Unlock()
		return nil
	}
	rows := make([]entry, 0, len(jobs))
	for id, w := range jobs {
		rows = append(rows, entry{id, w})
	}
	jobsMu.Unlock()
	result := make([]string, 0, len(rows))
	for _, r := range rows {
		if r.w == nil || r.w.term == nil || !safeID.MatchString(r.id) {
			return nil
		}
		r.w.term.Lock()
		ended := r.w.term.ended
		r.w.term.Unlock()
		if !ended {
			result = append(result, r.id)
		}
	}
	sort.Strings(result)
	return result
}
