package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gorilla/mux"
)

func (p *Plugin) handleAddReaction(w http.ResponseWriter, r *http.Request) {
	req, ok := p.prepareReactionRequest(w, r)
	if !ok {
		return
	}

	updated, err := p.changeReaction(r, req, p.store.AddReaction)
	if err != nil {
		p.writeReactionError(w, req.eventID, err)
		return
	}

	clientReactions := updated.Reactions.ToClientSummaries(req.userID)
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(clientReactions); err != nil {
		p.API.LogError("Failed to encode reactions response", "error", err.Error())
	}
}

func (p *Plugin) handleRemoveReaction(w http.ResponseWriter, r *http.Request) {
	req, ok := p.prepareReactionRequest(w, r)
	if !ok {
		return
	}

	updated, err := p.changeReaction(r, req, p.store.RemoveReaction)
	if err != nil {
		p.writeReactionError(w, req.eventID, err)
		return
	}

	clientReactions := updated.Reactions.ToClientSummaries(req.userID)
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(clientReactions); err != nil {
		p.API.LogError("Failed to encode reactions response", "error", err.Error())
	}
}

// Keep the write and its WebSocket notification in order with webhook scope
// changes and other reactions, including requests handled by other nodes.
func (p *Plugin) changeReaction(r *http.Request, req reactionRequest, change func(string, string, string) (*Event, error)) (*Event, error) {
	event, err := p.store.GetEvent(req.eventID)
	if err != nil {
		return nil, err
	}
	if event == nil {
		return nil, errReactionEventMissing
	}
	unlock, err := p.lockTeamWrites(r.Context(), event.TeamID)
	if err != nil {
		return nil, err
	}
	defer unlock()
	updated, err := change(req.eventID, req.icon, req.userID)
	if err != nil {
		return nil, err
	}
	summary := updated.Reactions[req.icon]
	p.publishReactionUpdate(updated, req.eventID, req.icon, summary.Count, summary.UserIDs)
	return updated, nil
}

func (p *Plugin) handleGetReactionUsers(w http.ResponseWriter, r *http.Request) {
	req, ok := p.prepareReactionRequest(w, r)
	if !ok {
		return
	}

	userIDs, err := p.store.GetReactionUsers(req.eventID, req.icon, req.userID)
	if err != nil {
		p.writeReactionError(w, req.eventID, err)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]interface{}{
		"user_ids": userIDs,
	}); err != nil {
		p.API.LogError("Failed to encode reaction users response", "error", err.Error())
	}
}

type reactionRequest struct {
	eventID string
	icon    string
	userID  string
}

func (p *Plugin) prepareReactionRequest(w http.ResponseWriter, r *http.Request) (reactionRequest, bool) {
	config := p.getConfiguration()
	if !config.enableReactions() {
		http.Error(w, "Reactions are disabled", http.StatusForbidden)
		return reactionRequest{}, false
	}

	vars := mux.Vars(r)
	eventID := vars["eventId"]
	icon := vars["icon"]

	if !isAllowedReaction(icon) {
		http.Error(w, "Invalid reaction icon", http.StatusBadRequest)
		return reactionRequest{}, false
	}

	userID := r.Header.Get("Mattermost-User-ID")

	return reactionRequest{eventID: eventID, icon: icon, userID: userID}, true
}

func (p *Plugin) writeReactionError(w http.ResponseWriter, eventID string, err error) {
	switch {
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		http.Error(w, "Timeline is busy; retry the request", http.StatusServiceUnavailable)
	case errors.Is(err, errReactionEventMissing):
		http.Error(w, "Event not found", http.StatusNotFound)
	case errors.Is(err, errReactionTeamAccess), errors.Is(err, errReactionChannelAccess):
		http.Error(w, err.Error(), http.StatusForbidden)
	default:
		p.API.LogError("Failed to process reaction", "event_id", eventID, "error", err.Error())
		http.Error(w, "Failed to process reaction", http.StatusInternalServerError)
	}
}
