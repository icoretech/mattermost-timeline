package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

func (p *Plugin) initRouter() *mux.Router {
	router := mux.NewRouter()

	// Webhook endpoint — authenticated via shared secret, no Mattermost session required
	router.HandleFunc("/webhook", p.handleWebhook).Methods(http.MethodPost)
	router.HandleFunc("/webhook/batch", p.handleWebhookBatch).Methods(http.MethodPost)

	// Internal API — requires Mattermost session
	apiRouter := router.PathPrefix("/api/v1").Subrouter()
	apiRouter.Use(p.mattermostAuthRequired)
	apiRouter.HandleFunc("/events", p.handleGetEvents).Methods(http.MethodGet)
	apiRouter.HandleFunc("/events/read", p.handleMarkEventsRead).Methods(http.MethodPost)
	apiRouter.HandleFunc("/admin/webhook-config", p.systemAdminRequired(http.HandlerFunc(p.handleGetWebhookConfig)).ServeHTTP).Methods(http.MethodGet)
	apiRouter.HandleFunc("/admin/test-event", p.systemAdminRequired(http.HandlerFunc(p.handleCreateTestEvent)).ServeHTTP).Methods(http.MethodPost)
	apiRouter.HandleFunc("/admin/webhook-tokens", p.systemAdminRequired(http.HandlerFunc(p.handleUpdateWebhookTokens)).ServeHTTP).Methods(http.MethodPut)
	apiRouter.HandleFunc("/events/{eventId}/reactions/{icon}", p.handleAddReaction).Methods(http.MethodPut)
	apiRouter.HandleFunc("/events/{eventId}/reactions/{icon}", p.handleRemoveReaction).Methods(http.MethodDelete)
	apiRouter.HandleFunc("/events/{eventId}/reactions/{icon}", p.handleGetReactionUsers).Methods(http.MethodGet)

	return router
}

func (p *Plugin) ServeHTTP(c *plugin.Context, w http.ResponseWriter, r *http.Request) {
	// Mattermost fetches and caches these headers over RPC. If the browser
	// disconnected before the first fetch, Header returns nil. Fetch while
	// the stream is live so later header writes cannot panic on disconnect.
	if w.Header() == nil {
		return
	}
	p.router.ServeHTTP(w, r)
}

func (p *Plugin) mattermostAuthRequired(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		userID := r.Header.Get("Mattermost-User-ID")
		if userID == "" {
			http.Error(w, "Not authorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (p *Plugin) systemAdminRequired(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		userID := r.Header.Get("Mattermost-User-ID")
		if !p.API.HasPermissionTo(userID, model.PermissionManageSystem) {
			http.Error(w, "System admin permission required", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// normalizeLinks converts a single legacy link to a links array, or returns the payload links.
func normalizeLinks(payload WebhookPayload) []EventLink {
	if len(payload.Links) > 0 {
		return payload.Links
	}
	if payload.Link != "" {
		return []EventLink{{URL: payload.Link}}
	}
	return nil
}

// mergeLinks appends new links to existing ones, deduplicating by URL.
func mergeLinks(existing, incoming []EventLink) []EventLink {
	seen := make(map[string]bool, len(existing))
	for _, l := range existing {
		seen[l.URL] = true
	}
	merged := make([]EventLink, len(existing))
	copy(merged, existing)
	for _, l := range incoming {
		if !seen[l.URL] {
			merged = append(merged, l)
			seen[l.URL] = true
		}
	}
	return merged
}

const maxWebhookBodyBytes = 256 * 1024
const maxWebhookBatchBodyBytes = 1024 * 1024
const maxWebhookBatchEvents = 50

type validatedWebhookRequest struct {
	teamID        string
	payload       WebhookPayload
	eventType     string
	incomingLinks []EventLink
	credential    webhookCredential
}

type storedWebhookEvent struct {
	oldChannels []string
	event       Event
	status      int
	eventName   string
}

type webhookHandlerError struct {
	message string
	status  int
	Code    string
	Params  map[string]string
}

type BatchWebhookResponse struct {
	Results []BatchWebhookResult `json:"results"`
}

type BatchWebhookResult struct {
	Index  int          `json:"index"`
	Status int          `json:"status"`
	Event  *ClientEvent `json:"event,omitempty"`
	Error  string       `json:"error,omitempty"`
}

func (p *Plugin) resolveWebhookTeamID(teamIdentifier string) (string, *webhookHandlerError) {
	teamIdentifier = strings.TrimSpace(teamIdentifier)
	if teamIdentifier == "" {
		return "", &webhookHandlerError{message: "team_id is required (query param or JSON field)", status: http.StatusBadRequest, Code: "team_required"}
	}

	if model.IsValidId(teamIdentifier) {
		team, appErr := p.API.GetTeam(teamIdentifier)
		if appErr == nil && team != nil {
			return team.Id, nil
		}
		if appErr != nil && appErr.StatusCode != http.StatusNotFound {
			return "", &webhookHandlerError{message: fmt.Sprintf("Failed to resolve team ID: %s", teamIdentifier), status: http.StatusInternalServerError, Code: "team_lookup_failed", Params: map[string]string{"team": teamIdentifier}}
		}
	}

	team, appErr := p.API.GetTeamByName(teamIdentifier)
	if appErr != nil || team == nil {
		return "", &webhookHandlerError{message: fmt.Sprintf("Invalid team ID or name: %s", teamIdentifier), status: http.StatusBadRequest, Code: "team_invalid", Params: map[string]string{"team": teamIdentifier}}
	}

	return team.Id, nil
}

func (p *Plugin) resolveWebhookChannelIDs(teamID string, channelIdentifiers []string) ([]string, *webhookHandlerError) {
	if len(channelIdentifiers) > maxChannelsPerEvent {
		return nil, &webhookHandlerError{message: fmt.Sprintf("Maximum %d channels per event", maxChannelsPerEvent), status: http.StatusBadRequest}
	}

	channelIDs := make([]string, 0, len(channelIdentifiers))
	seen := make(map[string]bool, len(channelIdentifiers))
	for _, channelIdentifier := range channelIdentifiers {
		channelID, handlerErr := p.resolveWebhookChannelID(teamID, channelIdentifier)
		if handlerErr != nil {
			return nil, handlerErr
		}
		if !seen[channelID] {
			seen[channelID] = true
			channelIDs = append(channelIDs, channelID)
		}
	}

	return channelIDs, nil
}

func (p *Plugin) resolveWebhookChannelID(teamID, channelIdentifier string) (string, *webhookHandlerError) {
	channelIdentifier = strings.TrimSpace(channelIdentifier)
	if channelIdentifier == "" {
		return "", &webhookHandlerError{message: "Channel ID or name cannot be empty", status: http.StatusBadRequest, Code: "channel_required"}
	}

	var ch *model.Channel
	var appErr *model.AppError
	if model.IsValidId(channelIdentifier) {
		ch, appErr = p.API.GetChannel(channelIdentifier)
	}
	if ch == nil && (appErr == nil || appErr.StatusCode == http.StatusNotFound) {
		ch, appErr = p.API.GetChannelByName(teamID, channelIdentifier, false)
	}
	if appErr != nil || ch == nil {
		return "", &webhookHandlerError{message: fmt.Sprintf("Invalid channel ID or name: %s", channelIdentifier), status: http.StatusBadRequest, Code: "channel_invalid", Params: map[string]string{"channel": channelIdentifier}}
	}
	if ch.TeamId != teamID {
		return "", &webhookHandlerError{message: fmt.Sprintf("Channel %s does not belong to team %s", channelIdentifier, teamID), status: http.StatusBadRequest, Code: "channel_team_mismatch", Params: map[string]string{"channel": channelIdentifier, "team": teamID}}
	}
	if ch.Type == model.ChannelTypeDirect || ch.Type == model.ChannelTypeGroup {
		return "", &webhookHandlerError{message: fmt.Sprintf("DM/GM channels are not supported: %s", channelIdentifier), status: http.StatusBadRequest, Code: "channel_dm_unsupported", Params: map[string]string{"channel": channelIdentifier}}
	}

	return ch.Id, nil
}

func (p *Plugin) handleWebhook(w http.ResponseWriter, r *http.Request) {
	config := p.getConfiguration()
	body, handlerErr := readWebhookBody(w, r, maxWebhookBodyBytes)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	credential, handlerErr := p.authenticateWebhookRequest(r, body, config)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	payload, handlerErr := decodeWebhookPayload(body)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	validated, handlerErr := p.validateWebhookPayloadForRequest(r, payload, credential)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	event, status, handlerErr := p.ingestWebhookEvent(r.Context(), validated)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	p.writeWebhookEventJSON(w, status, event)
}

func readWebhookBody(w http.ResponseWriter, r *http.Request, maxBytes int64) ([]byte, *webhookHandlerError) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		if strings.Contains(err.Error(), "http: request body too large") {
			return nil, &webhookHandlerError{message: "Payload too large", status: http.StatusRequestEntityTooLarge}
		}
		return nil, &webhookHandlerError{message: "Invalid JSON payload", status: http.StatusBadRequest}
	}
	return body, nil
}

func decodeWebhookPayload(body []byte) (WebhookPayload, *webhookHandlerError) {
	var payload WebhookPayload
	if err := json.Unmarshal(body, &payload); err != nil {
		return WebhookPayload{}, &webhookHandlerError{message: "Invalid JSON payload", status: http.StatusBadRequest}
	}
	return payload, nil
}

func (p *Plugin) validateWebhookPayloadForRequest(r *http.Request, payload WebhookPayload, credential webhookCredential) (validatedWebhookRequest, *webhookHandlerError) {
	teamIdentifier := r.URL.Query().Get("team_id")
	if teamIdentifier == "" {
		teamIdentifier = payload.TeamID
	}
	teamID, handlerErr := p.resolveWebhookTeamID(teamIdentifier)
	if handlerErr != nil {
		return validatedWebhookRequest{}, handlerErr
	}
	payload.TeamID = teamID

	if payload.Severity != nil {
		severity := strings.ToLower(strings.TrimSpace(*payload.Severity))
		payload.Severity = &severity
	}
	if payload.Status != nil {
		status := strings.ToLower(strings.TrimSpace(*payload.Status))
		payload.Status = &status
	}

	eventType := payload.EventType
	if eventType == "" {
		eventType = "generic"
	}

	channelIDs, handlerErr := p.resolveWebhookChannelIDs(teamID, payload.Channels)
	if handlerErr != nil {
		return validatedWebhookRequest{}, handlerErr
	}
	payload.Channels = channelIDs

	if !credential.Legacy && strings.TrimSpace(payload.Source) == "" && credential.Name != "" {
		payload.Source = credential.Name
	}

	incomingLinks := normalizeLinks(payload)
	if handlerErr := validateWebhookPayload(payload, incomingLinks); handlerErr != nil {
		return validatedWebhookRequest{}, handlerErr
	}
	if handlerErr := p.enforceWebhookCredentialScope(teamID, channelIDs, credential); handlerErr != nil {
		return validatedWebhookRequest{}, handlerErr
	}

	return validatedWebhookRequest{
		teamID:        teamID,
		payload:       payload,
		eventType:     eventType,
		incomingLinks: incomingLinks,
		credential:    credential,
	}, nil
}

func (p *Plugin) enforceWebhookCredentialScope(teamID string, payloadChannelIDs []string, credential webhookCredential) *webhookHandlerError {
	if credential.Legacy {
		return nil
	}

	if credential.Team != "" {
		allowedTeamID, handlerErr := p.resolveWebhookTeamID(credential.Team)
		if handlerErr != nil {
			return handlerErr
		}
		if allowedTeamID != teamID {
			return &webhookHandlerError{message: "Webhook token is not allowed for this team", status: http.StatusForbidden}
		}
	}

	if len(credential.Channels) == 0 {
		return nil
	}
	if len(payloadChannelIDs) == 0 {
		return &webhookHandlerError{message: "Webhook token is not allowed to publish team-wide events", status: http.StatusForbidden}
	}

	allowedChannelIDs := make(map[string]struct{}, len(credential.Channels))
	for _, channelIdentifier := range credential.Channels {
		channelID, handlerErr := p.resolveWebhookChannelID(teamID, channelIdentifier)
		if handlerErr != nil {
			return handlerErr
		}
		allowedChannelIDs[channelID] = struct{}{}
	}
	for _, channelID := range payloadChannelIDs {
		if _, ok := allowedChannelIDs[channelID]; !ok {
			return &webhookHandlerError{message: "Webhook token is not allowed for one or more channels", status: http.StatusForbidden}
		}
	}
	return nil
}

func (p *Plugin) storeWebhookEvent(request validatedWebhookRequest) (storedWebhookEvent, *webhookHandlerError) {
	if request.payload.ExternalID != "" {
		existingID, err := p.store.LookupByExternalID(request.teamID, request.payload.ExternalID)
		if err != nil {
			p.API.LogError("Failed to lookup external ID", "error", err.Error())
			return storedWebhookEvent{}, &webhookHandlerError{message: "Failed to lookup external ID", status: http.StatusInternalServerError}
		}

		if existingID != "" {
			existing, err := p.store.GetEvent(existingID)
			if err != nil {
				p.API.LogError("Failed to get existing event", "error", err.Error())
				return storedWebhookEvent{}, &webhookHandlerError{message: "Failed to get existing event", status: http.StatusInternalServerError}
			}
			if existing == nil {
				// Old retention passes left mappings pointing at expired events. A
				// conditional delete cannot remove a newer mapping for this key.
				deleted, appErr := p.API.KVCompareAndDelete(extIDKey(request.teamID, request.payload.ExternalID), []byte(existingID))
				if appErr != nil {
					p.API.LogError("Failed to clear stale external ID mapping", "error", appErr.Error())
					return storedWebhookEvent{}, &webhookHandlerError{message: "Failed to update external ID", status: http.StatusInternalServerError}
				}
				if !deleted {
					return storedWebhookEvent{}, &webhookHandlerError{message: "External ID mapping changed", status: http.StatusConflict}
				}
				return p.createWebhookEvent(request)
			}
			if existing.TeamID != request.teamID || existing.ID != existingID || existing.ExternalID != request.payload.ExternalID {
				return storedWebhookEvent{}, &webhookHandlerError{message: "External ID mapping is inconsistent", status: http.StatusInternalServerError}
			}
			if handlerErr := p.enforceWebhookCredentialScope(request.teamID, existing.Channels, request.credential); handlerErr != nil {
				return storedWebhookEvent{}, handlerErr
			}

			oldLinkCount := len(existing.Links)
			oldChannels := applyWebhookUpdate(existing, request.payload, request.eventType, request.incomingLinks)
			if len(existing.Links) > oldLinkCount {
				if handlerErr := validateWebhookLinkCount(existing.Links); handlerErr != nil {
					return storedWebhookEvent{}, handlerErr
				}
			}

			if err := p.store.UpdateEvent(request.teamID, oldChannels, *existing); err != nil {
				p.API.LogError("Failed to update event", "error", err.Error())
				return storedWebhookEvent{}, &webhookHandlerError{message: "Failed to update event", status: http.StatusInternalServerError}
			}

			return storedWebhookEvent{oldChannels: oldChannels, event: *existing, status: http.StatusOK, eventName: "updated_event"}, nil
		}
	}

	return p.createWebhookEvent(request)
}

func (p *Plugin) createWebhookEvent(request validatedWebhookRequest) (storedWebhookEvent, *webhookHandlerError) {
	event := newWebhookEvent(request.teamID, request.payload, request.eventType, request.incomingLinks)

	if err := p.store.AddEvent(request.teamID, event); err != nil {
		if errors.Is(err, errExternalIDAlreadyExists) {
			return storedWebhookEvent{}, &webhookHandlerError{message: "External ID already exists", status: http.StatusConflict}
		}
		p.API.LogError("Failed to store event", "error", err.Error())
		return storedWebhookEvent{}, &webhookHandlerError{message: "Failed to store event", status: http.StatusInternalServerError}
	}

	return storedWebhookEvent{event: event, status: http.StatusCreated, eventName: "new_event"}, nil
}

func applyWebhookUpdate(existing *Event, payload WebhookPayload, eventType string, incomingLinks []EventLink) []string {
	oldChannels := existing.Channels
	now := max(time.Now().UnixMilli(), existing.Timestamp+1)
	existing.Title = payload.Title
	existing.Message = payload.Message
	existing.EventType = eventType
	existing.Source = payload.Source
	existing.Timestamp = now
	if payload.ReplaceLinks != nil && *payload.ReplaceLinks {
		existing.Link = ""
		existing.Links = append([]EventLink(nil), incomingLinks...)
	} else {
		if len(existing.Links) == 0 && existing.Link != "" && len(incomingLinks) > 0 {
			existing.Links = []EventLink{{URL: existing.Link}}
			existing.Link = ""
		}
		existing.Links = mergeLinks(existing.Links, incomingLinks)
	}
	existing.Channels = payload.Channels
	applyWebhookMetadata(existing, payload, now)
	return oldChannels
}

func newWebhookEvent(teamID string, payload WebhookPayload, eventType string, incomingLinks []EventLink) Event {
	now := time.Now().UnixMilli()
	event := Event{
		ID:         uuid.New().String(),
		TeamID:     teamID,
		Timestamp:  now,
		Title:      payload.Title,
		Message:    payload.Message,
		Links:      incomingLinks,
		EventType:  eventType,
		Source:     payload.Source,
		ExternalID: payload.ExternalID,
		Channels:   payload.Channels,
	}
	applyWebhookMetadata(&event, payload, now)
	return event
}

func applyWebhookMetadata(event *Event, payload WebhookPayload, now int64) {
	if payload.CustomFields != nil {
		event.CustomFields = payload.CustomFields
	}
	if payload.Severity != nil {
		event.Severity = *payload.Severity
	}
	if payload.Status != nil {
		event.Status = *payload.Status
		if *payload.Status == "resolved" && (payload.ResolvedAt == nil || *payload.ResolvedAt == 0) {
			event.ResolvedAt = now
		}
		if *payload.Status != "resolved" && payload.ResolvedAt != nil && *payload.ResolvedAt == 0 {
			event.ResolvedAt = 0
		}
	}
	if payload.Environment != nil {
		event.Environment = *payload.Environment
	}
	if payload.ExpiresAt != nil {
		event.ExpiresAt = *payload.ExpiresAt
	}
	if payload.Pinned != nil {
		event.Pinned = *payload.Pinned
	}
	if payload.ResolvedAt != nil && (payload.Status == nil || *payload.Status != "resolved" || *payload.ResolvedAt != 0) {
		event.ResolvedAt = *payload.ResolvedAt
	}
}

func (p *Plugin) publishTimelineEventResponse(eventName string, event Event) (ClientEvent, *webhookHandlerError) {
	clientEvent := clientEventFrom(event, "")
	websocketJSON, err := json.Marshal(clientEvent)
	if err != nil {
		p.API.LogError("Failed to marshal event for broadcast", "error", err.Error())
		return ClientEvent{}, &webhookHandlerError{message: "Failed to serialize event", status: http.StatusInternalServerError}
	}

	p.publishTimelineEvent(eventName, event, websocketJSON)
	return webhookEventResponseFrom(event), nil
}

func (p *Plugin) writeTimelineEventResponse(w http.ResponseWriter, status int, eventName string, event Event) {
	clientEvent, handlerErr := p.publishTimelineEventResponse(eventName, event)
	if handlerErr != nil {
		http.Error(w, handlerErr.message, handlerErr.status)
		return
	}

	p.writeWebhookEventJSON(w, status, clientEvent)
}

func (p *Plugin) writeWebhookEventJSON(w http.ResponseWriter, status int, clientEvent ClientEvent) {
	responseJSON, err := json.Marshal(clientEvent)
	if err != nil {
		p.API.LogError("Failed to marshal webhook event response", "error", err.Error())
		http.Error(w, "Failed to serialize event", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(responseJSON)
}
