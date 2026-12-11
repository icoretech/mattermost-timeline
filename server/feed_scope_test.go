package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin/plugintest"
	"github.com/stretchr/testify/require"
)

// An index and the event record are read separately. A concurrent rescope
// or prune can invalidate the index snapshot even when every write succeeds.
func TestFeedUsesCurrentEventScopeAndTimestamp(t *testing.T) {
	for _, channelID := range []string{"", "release"} {
		t.Run("channel="+channelID, func(t *testing.T) {
			api := &plugintest.API{}
			store := NewEventStore(api, 10)
			ids := []string{"old", "moved", "elsewhere", "other-team", "b", "pruned", "a"}
			index, err := json.Marshal(ids)
			require.NoError(t, err)
			api.On("KVGet", globalIndexKey("team")).Return(index, (*model.AppError)(nil))
			api.On("KVGet", eventKey("pruned")).Return([]byte(nil), (*model.AppError)(nil))
			if channelID != "" {
				api.On("KVGet", channelIndexKey("team", channelID)).Return([]byte(`["moved"]`), (*model.AppError)(nil))
			}
			for _, event := range []Event{
				{ID: "old", TeamID: "team", Timestamp: 1},
				{ID: "moved", TeamID: "team", Timestamp: 3, Channels: []string{"release"}},
				{ID: "elsewhere", TeamID: "team", Timestamp: 10, Channels: []string{"archived"}},
				{ID: "other-team", TeamID: "other", Timestamp: 10},
				{ID: "b", TeamID: "team", Timestamp: 2},
				{ID: "a", TeamID: "team", Timestamp: 2},
			} {
				record, err := json.Marshal(event)
				require.NoError(t, err)
				api.On("KVGet", eventKey(event.ID)).Return(record, (*model.AppError)(nil))
			}
			events, err := store.loadScopedEvents("team", channelID, nil)
			require.NoError(t, err)
			var got []string
			for _, e := range events {
				got = append(got, e.ID)
			}
			want := []string{"a", "b", "old"}
			if channelID != "" {
				want = append([]string{"moved"}, want...)
			}
			require.Equal(t, want, got)
		})
	}
}

func TestScopedReadReportsUnreadableRecords(t *testing.T) {
	api := &plugintest.API{}
	store := NewEventStore(api, 10)
	api.On("KVGet", globalIndexKey("team")).Return([]byte(`["event"]`), (*model.AppError)(nil))
	api.On("KVGet", eventKey("event")).Return([]byte("invalid persisted JSON"), (*model.AppError)(nil))
	_, err := store.loadScopedEvents("team", "", nil)
	require.ErrorContains(t, err, "failed to unmarshal event")
}

func TestFeedRequiresActiveTeamMembership(t *testing.T) {
	for _, check := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/v1/events?team_id=team", ""},
		{http.MethodPost, "/api/v1/events/read", `{"team_id":"team","event_ids":["event"]}`},
	} {
		t.Run(check.path, func(t *testing.T) {
			api := &plugintest.API{}
			p := newTestPlugin(t, api, &configuration{})
			api.On("GetTeamMember", "team", "viewer").Return(&model.TeamMember{TeamId: "team", UserId: "viewer", DeleteAt: 10}, (*model.AppError)(nil))
			req := httptest.NewRequest(check.method, check.path, strings.NewReader(check.body))
			req.Header.Set("Mattermost-User-ID", "viewer")
			res := httptest.NewRecorder()
			p.router.ServeHTTP(res, req)
			require.Equal(t, http.StatusForbidden, res.Code)
			api.AssertExpectations(t)
		})
	}
}
