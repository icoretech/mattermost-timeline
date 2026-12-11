package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin/plugintest"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestReactionReadRequiresActiveTeamMembership(t *testing.T) {
	api := &plugintest.API{}
	p := newTestPlugin(t, api, &configuration{EnableReactions: true})
	event := Event{ID: "event", TeamID: "team"}
	encoded, err := json.Marshal(event)
	require.NoError(t, err)
	api.On("KVGet", eventKey(event.ID)).Return(encoded, (*model.AppError)(nil))
	api.On("GetTeamMember", "team", "user").Return(&model.TeamMember{DeleteAt: 1}, (*model.AppError)(nil))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/events/event/reactions/eyes", nil)
	req.Header.Set("Mattermost-User-ID", "user")
	rec := httptest.NewRecorder()
	p.router.ServeHTTP(rec, req)

	require.Equal(t, http.StatusForbidden, rec.Code)
}

func TestReactionRetryUsesCurrentChannelMembership(t *testing.T) {
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		t.Run(method, func(t *testing.T) {
			api := &plugintest.API{}
			p := newTestPlugin(t, api, &configuration{EnableReactions: true})
			event := Event{ID: "event", TeamID: "team", Channels: []string{"before"}}
			if method == http.MethodDelete {
				event.Reactions = EventReactions{"eyes": {Count: 1, UserIDs: []string{"user"}}}
			}
			before, err := json.Marshal(event)
			require.NoError(t, err)
			event.Channels = []string{"after"}
			after, err := json.Marshal(event)
			require.NoError(t, err)

			// A second plugin instance moves the event just before the first CAS.
			current := before
			api.On("KVGet", eventKey(event.ID)).Return(func(string) []byte { return current }, (*model.AppError)(nil))
			api.On("GetTeamMember", "team", "user").Return(&model.TeamMember{}, (*model.AppError)(nil))
			api.On("GetChannelMember", "before", "user").Return(&model.ChannelMember{}, (*model.AppError)(nil))
			api.On("GetChannelMember", "after", "user").Return((*model.ChannelMember)(nil), model.NewAppError("test", "not_found", nil, "", http.StatusNotFound))
			api.On("KVCompareAndSet", eventKey(event.ID), before, mock.Anything).Run(func(mock.Arguments) { current = after }).Return(false, (*model.AppError)(nil)).Once()

			req := httptest.NewRequest(method, "/api/v1/events/event/reactions/eyes", nil)
			req.Header.Set("Mattermost-User-ID", "user")
			rec := httptest.NewRecorder()
			p.router.ServeHTTP(rec, req)

			require.Equal(t, http.StatusForbidden, rec.Code)
			api.AssertNumberOfCalls(t, "KVCompareAndSet", 1)
			api.AssertNumberOfCalls(t, "PublishWebSocketEvent", 0)
			api.AssertExpectations(t)
		})
	}
}

func TestLastReactionRemovalBroadcastsEmptyUserList(t *testing.T) {
	api := &plugintest.API{}
	p := newTestPlugin(t, api, &configuration{EnableReactions: true})
	event := Event{ID: "event", TeamID: "team", Reactions: EventReactions{"eyes": {Count: 1, UserIDs: []string{"user"}}}}
	encoded, err := json.Marshal(event)
	require.NoError(t, err)
	api.On("KVGet", eventKey(event.ID)).Return(encoded, (*model.AppError)(nil))
	api.On("GetTeamMember", "team", "user").Return(&model.TeamMember{}, (*model.AppError)(nil))
	api.On("KVCompareAndSet", eventKey(event.ID), encoded, mock.Anything).Return(true, (*model.AppError)(nil))
	var payload string
	api.On("PublishWebSocketEvent", "reaction_updated", mock.Anything, &model.WebsocketBroadcast{TeamId: "team"}).Run(func(args mock.Arguments) {
		payload = args.Get(1).(map[string]interface{})["payload"].(string)
	}).Return().Once()

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/events/event/reactions/eyes", nil)
	req.Header.Set("Mattermost-User-ID", "user")
	rec := httptest.NewRecorder()
	p.router.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	require.JSONEq(t, `{"event_id":"event","icon":"eyes","count":0,"user_ids":[]}`, payload)
	api.AssertExpectations(t)
}
