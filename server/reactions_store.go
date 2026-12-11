package main

import (
	"encoding/json"
	"errors"
	"fmt"
)

const maxReactionRetries = 3

// AddReaction adds a user's reaction to an event using KVCompareAndSet for concurrency safety.
func (s *EventStore) AddReaction(eventID, icon, userID string) (*Event, error) {
	return s.mutateReaction(eventID, userID, "add reaction", func(event *Event) bool {
		if event.Reactions == nil {
			event.Reactions = make(EventReactions)
		}

		summary := event.Reactions[icon]
		for _, uid := range summary.UserIDs {
			if uid == userID {
				return false
			}
		}

		summary.UserIDs = append(summary.UserIDs, userID)
		summary.Count = len(summary.UserIDs)
		event.Reactions[icon] = summary
		return true
	})
}

// RemoveReaction removes a user's reaction from an event using KVCompareAndSet.
func (s *EventStore) RemoveReaction(eventID, icon, userID string) (*Event, error) {
	return s.mutateReaction(eventID, userID, "remove reaction", func(event *Event) bool {
		if event.Reactions == nil {
			return false
		}

		summary, exists := event.Reactions[icon]
		if !exists {
			return false
		}

		filtered := make([]string, 0, len(summary.UserIDs))
		for _, uid := range summary.UserIDs {
			if uid != userID {
				filtered = append(filtered, uid)
			}
		}

		if len(filtered) == len(summary.UserIDs) {
			return false
		}

		if len(filtered) == 0 {
			delete(event.Reactions, icon)
		} else {
			summary.UserIDs = filtered
			summary.Count = len(filtered)
			event.Reactions[icon] = summary
		}
		return true
	})
}

var (
	errReactionEventMissing  = errors.New("event not found")
	errReactionTeamAccess    = errors.New("not a member of this team")
	errReactionChannelAccess = errors.New("not a member of the event's channel")
)

// Check membership against the exact event revision returned to the reader
// or used as the expected value of a reaction CAS. Webhooks can change scope.
func (s *EventStore) reactionSnapshot(eventID, userID string) (Event, []byte, error) {
	data, appErr := s.api.KVGet(eventKey(eventID))
	if appErr != nil {
		return Event{}, nil, fmt.Errorf("failed to get event: %w", appErr)
	}
	if data == nil {
		return Event{}, nil, errReactionEventMissing
	}
	var event Event
	if err := json.Unmarshal(data, &event); err != nil {
		return Event{}, nil, fmt.Errorf("failed to unmarshal event: %w", err)
	}

	member, appErr := s.api.GetTeamMember(event.TeamID, userID)
	if appErr != nil || member == nil || member.DeleteAt != 0 {
		return Event{}, nil, errReactionTeamAccess
	}
	if len(event.Channels) == 0 {
		return event, data, nil
	}
	for _, channelID := range event.Channels {
		if member, appErr := s.api.GetChannelMember(channelID, userID); appErr == nil && member != nil {
			return event, data, nil
		}
	}
	return Event{}, nil, errReactionChannelAccess
}

func (s *EventStore) mutateReaction(eventID, userID, operation string, mutate func(*Event) bool) (*Event, error) {
	for attempt := 0; attempt < maxReactionRetries; attempt++ {
		event, data, err := s.reactionSnapshot(eventID, userID)
		if err != nil {
			return nil, err
		}

		if !mutate(&event) {
			return &event, nil
		}

		newData, err := json.Marshal(event)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal event: %w", err)
		}

		ok, appErr := s.api.KVCompareAndSet(eventKey(eventID), data, newData)
		if appErr != nil {
			return nil, fmt.Errorf("failed to compare-and-set: %w", appErr)
		}
		if ok {
			return &event, nil
		}
		// Conflict — retry
	}
	return nil, fmt.Errorf("failed to %s after %d retries (conflict)", operation, maxReactionRetries)
}

// GetReactionUsers returns all user IDs for a specific reaction icon on an event.
func (s *EventStore) GetReactionUsers(eventID, icon, userID string) ([]string, error) {
	event, _, err := s.reactionSnapshot(eventID, userID)
	if err != nil {
		return nil, err
	}
	users := event.Reactions[icon].UserIDs
	if users == nil {
		return []string{}, nil
	}
	return users, nil
}
