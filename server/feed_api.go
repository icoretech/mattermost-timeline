package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

type markEventsReadRequest struct {
	TeamID    string           `json:"team_id"`
	ChannelID string           `json:"channel_id,omitempty"`
	EventIDs  []string         `json:"event_ids"`
	SeenAt    map[string]int64 `json:"seen_at,omitempty"`
}

func (p *Plugin) getVisibleEventsForUser(userID, teamID, channelID string, requested map[string]bool) ([]Event, *webhookHandlerError) {
	if member, appErr := p.API.GetTeamMember(teamID, userID); appErr != nil || member == nil || member.DeleteAt != 0 {
		return nil, &webhookHandlerError{message: "Not a member of this team", status: http.StatusForbidden}
	}

	if channelID != "" {
		if member, appErr := p.API.GetChannelMember(channelID, userID); appErr != nil || member == nil {
			return nil, &webhookHandlerError{message: "Not a member of this channel", status: http.StatusForbidden}
		}
	}

	events, err := p.store.loadScopedEvents(teamID, channelID, requested)
	if err != nil {
		p.API.LogError("Failed to get events", "error", err.Error())
		return nil, &webhookHandlerError{message: "Failed to get events", status: http.StatusInternalServerError}
	}
	return events, nil
}

func parseEventFilterOptions(r *http.Request, now int64) (EventFilterOptions, *webhookHandlerError) {
	query := r.URL.Query()
	filters := EventFilterOptions{
		Query:       query.Get("q"),
		EventType:   query.Get("event_type"),
		Source:      query.Get("source"),
		Severity:    strings.TrimSpace(query.Get("severity")),
		Status:      strings.TrimSpace(query.Get("status")),
		Environment: query.Get("environment"),
		Now:         now,
	}
	if filters.Severity != "" && !isAllowedStringValue(filters.Severity, allowedSeverities) {
		return EventFilterOptions{}, &webhookHandlerError{message: "invalid severity filter", status: http.StatusBadRequest}
	}
	if filters.Status != "" && !isAllowedStringValue(filters.Status, allowedStatuses) {
		return EventFilterOptions{}, &webhookHandlerError{message: "invalid status filter", status: http.StatusBadRequest}
	}
	var handlerErr *webhookHandlerError
	filters.Pinned, handlerErr = parseOptionalBoolFilter(query.Get("pinned"), "pinned")
	if handlerErr != nil {
		return EventFilterOptions{}, handlerErr
	}
	filters.Active, handlerErr = parseOptionalBoolFilter(query.Get("active"), "active")
	if handlerErr != nil {
		return EventFilterOptions{}, handlerErr
	}
	filters.Unread, handlerErr = parseOptionalBoolFilter(query.Get("unread"), "unread")
	if handlerErr != nil {
		return EventFilterOptions{}, handlerErr
	}
	return filters, nil
}

func parseOptionalBoolFilter(rawValue, name string) (*bool, *webhookHandlerError) {
	if rawValue == "" {
		return nil, nil
	}
	value, err := strconv.ParseBool(rawValue)
	if err != nil {
		return nil, &webhookHandlerError{message: name + " must be true or false", status: http.StatusBadRequest}
	}
	return &value, nil
}

func unreadIDSet(events []Event) map[string]struct{} {
	unreadIDs := make(map[string]struct{}, len(events))
	for _, event := range events {
		unreadIDs[event.ID] = struct{}{}
	}
	return unreadIDs
}

func (p *Plugin) handleGetEvents(w http.ResponseWriter, r *http.Request) {
	teamID := r.URL.Query().Get("team_id")
	if teamID == "" {
		http.Error(w, "team_id is required", http.StatusBadRequest)
		return
	}

	config := p.getConfiguration()

	offsetParam := r.URL.Query().Get("offset")
	offset := 0
	if offsetParam != "" {
		parsedOffset, err := strconv.Atoi(offsetParam)
		if err != nil {
			http.Error(w, "offset must be an integer", http.StatusBadRequest)
			return
		}
		offset = parsedOffset
	}
	if offset < 0 {
		http.Error(w, "offset must be non-negative", http.StatusBadRequest)
		return
	}

	limitParam := r.URL.Query().Get("limit")
	limit := 50
	if limitParam != "" {
		parsedLimit, err := strconv.Atoi(limitParam)
		if err != nil {
			http.Error(w, "limit must be an integer", http.StatusBadRequest)
			return
		}
		if parsedLimit <= 0 {
			http.Error(w, "limit must be positive", http.StatusBadRequest)
			return
		}
		limit = parsedLimit
	}
	if maxDisplay := config.maxEventsDisplayedInt(); limit > maxDisplay {
		limit = maxDisplay
	}

	userID := r.Header.Get("Mattermost-User-ID")
	channelID := r.URL.Query().Get("channel_id")
	now := time.Now().UnixMilli()
	filters, handlerErr := parseEventFilterOptions(r, now)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	allEvents, handlerErr := p.getVisibleEventsForUser(userID, teamID, channelID, nil)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}
	baselineTimestamp := maxEventTimestamp(allEvents)
	if baselineTimestamp == 0 {
		baselineTimestamp = now
	}
	allUnread, _, err := p.store.GetUnreadEventsForContext(userID, teamID, channelID, allEvents, baselineTimestamp)
	if err != nil {
		p.API.LogError("Failed to get read state", "error", err.Error())
		http.Error(w, "Failed to get events", http.StatusInternalServerError)
		return
	}
	unreadIDs := unreadIDSet(allUnread)
	if hasEventFilters(filters) {
		allEvents = filterEvents(allEvents, filters, unreadIDs)
	}
	total := len(allEvents)
	events := paginateEvents(allEvents, total, offset, limit)
	unreadEvents := filterEvents(events, EventFilterOptions{Unread: boolPtr(true)}, unreadIDs)

	resp := EventsResponse{
		AutoOpen:        channelID != "" && slices.Contains(config.AutoOpenChannels, channelID),
		Events:          clientEventsFrom(events, userID),
		UnreadEvents:    clientEventsFrom(unreadEvents, userID),
		Total:           total,
		TimelineOrder:   config.timelineOrder(),
		EnableReactions: config.enableReactions(),
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(resp); err != nil {
		p.API.LogError("Failed to encode events response", "error", err.Error())
	}
}

func (p *Plugin) handleMarkEventsRead(w http.ResponseWriter, r *http.Request) {
	var payload markEventsReadRequest
	const maxReadRequestBytes = 32 * 1024 // 100 UUIDs, repeated with timestamps, fit comfortably.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxReadRequestBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "Payload too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "Invalid JSON payload", http.StatusBadRequest)
		return
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		http.Error(w, "Invalid JSON payload", http.StatusBadRequest)
		return
	}
	if payload.TeamID == "" {
		http.Error(w, "team_id is required", http.StatusBadRequest)
		return
	}
	if len(payload.EventIDs) > 100 {
		http.Error(w, "too many event_ids", http.StatusBadRequest)
		return
	}

	var requested map[string]bool
	if len(payload.EventIDs) != 0 {
		requested = stringSet(payload.EventIDs)
	}
	for id, ts := range payload.SeenAt {
		if !requested[id] || ts <= 0 {
			http.Error(w, "invalid seen_at revision", http.StatusBadRequest)
			return
		}
	}
	userID := r.Header.Get("Mattermost-User-ID")
	visibleEvents, handlerErr := p.getVisibleEventsForUser(userID, payload.TeamID, payload.ChannelID, requested)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	if requested == nil {
		visibleEvents = paginateEvents(visibleEvents, len(visibleEvents), 0, p.getConfiguration().maxEventsDisplayedInt())
	}
	for i := range visibleEvents {
		event := &visibleEvents[i]
		if revision, ok := payload.SeenAt[event.ID]; ok {
			event.Timestamp = min(event.Timestamp, revision)
		}
	}

	readState, err := p.store.MarkEventsRead(userID, payload.TeamID, payload.ChannelID, visibleEvents)
	if err != nil {
		p.API.LogError("Failed to mark events read", "error", err.Error())
		http.Error(w, "Failed to mark events read", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(readState); err != nil {
		p.API.LogError("Failed to encode read state response", "error", err.Error())
	}
}
