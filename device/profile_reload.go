package main

import (
	"encoding/json"
	"reflect"
)

func reloadProfile(raw json.RawMessage, active map[string]Profile, idle bool) (string, Profile, bool) {
	var req struct {
		ID        string
		ProfileID string `json:"profile_id"`
		From, To  string
		Profile   Profile
	}
	if json.Unmarshal(raw, &req) != nil || !safeID.MatchString(req.ID) || !safeID.MatchString(req.ProfileID) ||
		!safeID.MatchString(req.From) || !safeID.MatchString(req.To) ||
		req.From == req.To || req.Profile.ID != req.ProfileID || req.Profile.Version != req.To || !idle {
		return req.ID, Profile{}, false
	}
	old, ok := active[req.ProfileID]
	if !ok || old.Version != req.From || old.Adapter != "codex" {
		return req.ID, Profile{}, false
	}
	old.Version = req.To
	if !reflect.DeepEqual(old, req.Profile) {
		return req.ID, Profile{}, false
	}
	return req.ID, req.Profile, true
}
