package main

// EventLink represents a labeled link attached to an event.
type EventLink struct {
	URL   string `json:"url"`
	Label string `json:"label,omitempty"`
}

// ReactionSummary stores the full reaction data in KV.
type ReactionSummary struct {
	Count   int      `json:"count"`
	UserIDs []string `json:"user_ids"`
}

// EventReactions maps icon names to their reaction summaries.
type EventReactions map[string]ReactionSummary

// ReactionClientSummary is the lightweight wire format sent to clients.
type ReactionClientSummary struct {
	Count       int      `json:"count"`
	Self        bool     `json:"self"`
	RecentUsers []string `json:"recent_users"`
}

type TimelineOrder string

const (
	TimelineOrderOldestFirst TimelineOrder = "oldest_first"
	TimelineOrderNewestFirst TimelineOrder = "newest_first"
)

var allowedReactionIcons = []string{"eyes", "wrench", "check", "megaphone", "thumbs-up", "hand", "party", "heart"}

var allowedReactionIconSet = func() map[string]struct{} {
	set := make(map[string]struct{}, len(allowedReactionIcons))
	for _, icon := range allowedReactionIcons {
		set[icon] = struct{}{}
	}
	return set
}()

func isAllowedReaction(icon string) bool {
	_, ok := allowedReactionIconSet[icon]
	return ok
}

// Event represents a single event in the timeline.
type Event struct {
	ID           string         `json:"id"`
	TeamID       string         `json:"team_id"`
	Timestamp    int64          `json:"timestamp"`
	Title        string         `json:"title"`
	Message      string         `json:"message,omitempty"`
	Link         string         `json:"link,omitempty"`
	Links        []EventLink    `json:"links,omitempty"`
	EventType    string         `json:"event_type"`
	Source       string         `json:"source,omitempty"`
	ExternalID   string         `json:"external_id,omitempty"`
	Severity     string         `json:"severity,omitempty"`
	Status       string         `json:"status,omitempty"`
	Environment  string         `json:"environment,omitempty"`
	ExpiresAt    int64          `json:"expires_at,omitempty"`
	Pinned       bool           `json:"pinned,omitempty"`
	ResolvedAt   int64          `json:"resolved_at,omitempty"`
	Reactions    EventReactions `json:"reactions,omitempty"`
	Channels     []string       `json:"channels,omitempty"`
	CustomFields []CustomField  `json:"custom_fields,omitempty"`
}

// ClientEvent is the timeline event shape exposed over HTTP and WebSocket APIs.
type ClientEvent struct {
	ID              string                           `json:"id"`
	TeamID          string                           `json:"team_id"`
	Timestamp       int64                            `json:"timestamp"`
	Title           string                           `json:"title"`
	Message         string                           `json:"message,omitempty"`
	Link            string                           `json:"link,omitempty"`
	Links           []EventLink                      `json:"links,omitempty"`
	EventType       string                           `json:"event_type"`
	Source          string                           `json:"source,omitempty"`
	ExternalID      string                           `json:"external_id,omitempty"`
	Severity        string                           `json:"severity,omitempty"`
	Status          string                           `json:"status,omitempty"`
	Environment     string                           `json:"environment,omitempty"`
	ExpiresAt       int64                            `json:"expires_at,omitempty"`
	Pinned          bool                             `json:"pinned,omitempty"`
	ResolvedAt      int64                            `json:"resolved_at,omitempty"`
	Channels        []string                         `json:"channels,omitempty"`
	ClientReactions map[string]ReactionClientSummary `json:"client_reactions,omitempty"`
	CustomFields    []CustomField                    `json:"custom_fields,omitempty"`
}

// WebhookPayload is the expected JSON body from external services.
type WebhookPayload struct {
	Title        string        `json:"title"`
	Message      string        `json:"message,omitempty"`
	Link         string        `json:"link,omitempty"`
	Links        []EventLink   `json:"links,omitempty"`
	EventType    string        `json:"event_type"`
	Source       string        `json:"source,omitempty"`
	TeamID       string        `json:"team_id,omitempty"`
	ExternalID   string        `json:"external_id,omitempty"`
	ReplaceLinks *bool         `json:"replace_links,omitempty"`
	Channels     []string      `json:"channels,omitempty"`
	Severity     *string       `json:"severity,omitempty"`
	Status       *string       `json:"status,omitempty"`
	Environment  *string       `json:"environment,omitempty"`
	ExpiresAt    *int64        `json:"expires_at,omitempty"`
	Pinned       *bool         `json:"pinned,omitempty"`
	ResolvedAt   *int64        `json:"resolved_at,omitempty"`
	CustomFields []CustomField `json:"custom_fields,omitempty"`
}

// EventsResponse is returned by the GET /api/v1/events endpoint.
type EventsResponse struct {
	AutoOpen        bool          `json:"auto_open,omitempty"`
	Events          []ClientEvent `json:"events"`
	UnreadEvents    []ClientEvent `json:"unread_events"`
	Total           int           `json:"total"`
	TimelineOrder   TimelineOrder `json:"timeline_order"`
	EnableReactions bool          `json:"enable_reactions"`
}

func clientEventFrom(event Event, currentUserID string) ClientEvent {
	return ClientEvent{
		ID:              event.ID,
		TeamID:          event.TeamID,
		Timestamp:       event.Timestamp,
		Title:           event.Title,
		Message:         event.Message,
		Link:            event.Link,
		Links:           event.Links,
		EventType:       event.EventType,
		Source:          event.Source,
		ExternalID:      event.ExternalID,
		Channels:        event.Channels,
		Severity:        event.Severity,
		Status:          event.Status,
		Environment:     event.Environment,
		ExpiresAt:       event.ExpiresAt,
		Pinned:          event.Pinned,
		ResolvedAt:      event.ResolvedAt,
		CustomFields:    event.CustomFields,
		ClientReactions: event.Reactions.ToClientSummaries(currentUserID),
	}
}

func webhookEventResponseFrom(event Event) ClientEvent {
	clientEvent := clientEventFrom(event, "")
	clientEvent.ClientReactions = nil
	return clientEvent
}

func clientEventsFrom(events []Event, currentUserID string) []ClientEvent {
	clientEvents := make([]ClientEvent, len(events))
	for i, event := range events {
		clientEvents[i] = clientEventFrom(event, currentUserID)
	}
	return clientEvents
}

// ToClientSummaries converts full reaction data to lightweight client format.
func (r EventReactions) ToClientSummaries(currentUserID string) map[string]ReactionClientSummary {
	if len(r) == 0 {
		return map[string]ReactionClientSummary{}
	}
	result := make(map[string]ReactionClientSummary, len(r))
	for icon, summary := range r {
		isSelf := false
		for _, uid := range summary.UserIDs {
			if uid == currentUserID {
				isSelf = true
				break
			}
		}
		recentCount := 3
		if len(summary.UserIDs) < recentCount {
			recentCount = len(summary.UserIDs)
		}
		recent := make([]string, recentCount)
		copy(recent, summary.UserIDs[len(summary.UserIDs)-recentCount:])
		result[icon] = ReactionClientSummary{
			Count:       summary.Count,
			Self:        isSelf,
			RecentUsers: recent,
		}
	}
	return result
}
