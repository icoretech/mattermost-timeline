package main

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
)

// Scope indexes select candidates; the records determine visibility because a
// concurrent update or retention pass may have changed them since the index read.
// An empty channel selects only team-wide events. A nil ID set selects all IDs.
func (s *EventStore) loadScopedEvents(teamID, channelID string, requested map[string]bool) ([]Event, error) {
	var channelIDs []string
	if channelID != "" {
		var err error
		channelIDs, err = s.loadIndexIDs(channelIndexKey(teamID, channelID), "channel index")
		if err != nil {
			return nil, err
		}
	}
	globalIDs, err := s.loadIndexIDs(globalIndexKey(teamID), "global index")
	if err != nil {
		return nil, err
	}
	ids := mergeUniqueIDs(channelIDs, globalIDs)
	events := make([]Event, 0, len(ids))
	for _, id := range ids {
		if requested != nil && !requested[id] {
			continue
		}
		event, err := s.GetEvent(id)
		if err != nil {
			return nil, fmt.Errorf("failed to load event %s: %w", id, err)
		}
		if event == nil || event.TeamID != teamID {
			continue
		}
		if len(event.Channels) != 0 && (channelID == "" || !slices.Contains(event.Channels, channelID)) {
			continue
		}
		events = append(events, *event)
	}
	slices.SortFunc(events, func(a, b Event) int {
		if order := cmp.Compare(b.Timestamp, a.Timestamp); order != 0 {
			return order
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return events, nil
}

func (s *EventStore) loadIndexIDs(key, label string) ([]string, error) {
	data, appErr := s.api.KVGet(key)
	if appErr != nil {
		return nil, fmt.Errorf("failed to get %s: %w", label, appErr)
	}
	if data == nil {
		return nil, nil
	}

	var ids []string
	if err := json.Unmarshal(data, &ids); err != nil {
		return nil, fmt.Errorf("failed to unmarshal %s: %w", label, err)
	}
	return ids, nil
}

func mergeUniqueIDs(primary, secondary []string) []string {
	seen := make(map[string]bool, len(primary)+len(secondary))
	ids := make([]string, 0, len(primary)+len(secondary))
	for _, id := range primary {
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	for _, id := range secondary {
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	return ids
}

func paginateEvents(events []Event, total, offset, limit int) []Event {
	if offset >= total {
		return []Event{}
	}
	end := offset + min(limit, total-offset)

	return events[offset:end]
}
