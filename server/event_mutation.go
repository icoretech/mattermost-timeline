package main

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/pluginapi/cluster"
)

// A feed mutation spans the event, its external ID, retention and scope indexes,
// and the websocket notification. Keep concurrent writers on all nodes in order.
func (p *Plugin) lockTeamWrites(ctx context.Context, teamID string) (func(), error) {
	return p.lockWrites(ctx, "timeline_events_"+teamID)
}

func (p *Plugin) lockWrites(ctx context.Context, key string) (func(), error) {
	m, err := cluster.NewMutex(p.API, key)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := m.LockWithContext(ctx); err != nil {
		return nil, fmt.Errorf("wait for timeline write: %w", err)
	}
	return m.Unlock, nil
}

func (p *Plugin) ingestWebhookEvent(ctx context.Context, request validatedWebhookRequest) (ClientEvent, int, *webhookHandlerError) {
	unlock, err := p.lockTeamWrites(ctx, request.teamID)
	if err != nil {
		return ClientEvent{}, 0, &webhookHandlerError{message: "Timeline is busy; retry the request", status: http.StatusServiceUnavailable}
	}
	defer unlock()
	stored, handlerErr := p.storeWebhookEvent(request)
	if handlerErr != nil {
		return ClientEvent{}, 0, handlerErr
	}
	if stored.eventName == "updated_event" {
		p.notifyRemovedScopes(stored.event, stored.oldChannels)
	}
	result, handlerErr := p.publishTimelineEventResponse(stored.eventName, stored.event)
	return result, stored.status, handlerErr
}

func (p *Plugin) notifyRemovedScopes(event Event, previous []string) {
	if len(event.Channels) == 0 {
		return
	}
	notify := func(channelID string) {
		target := &model.WebsocketBroadcast{ChannelId: channelID}
		if channelID == "" {
			target.TeamId = event.TeamID
		}
		p.API.PublishWebSocketEvent("removed_event", map[string]any{
			"team_id": event.TeamID, "event_id": event.ID, "channel_id": channelID,
		}, target)
	}
	if len(previous) == 0 {
		notify("")
		return
	}
	for _, old := range previous {
		if !slices.Contains(event.Channels, old) {
			notify(old)
		}
	}
}
