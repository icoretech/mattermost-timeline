package main

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin/plugintest"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestReadAcknowledgementAcrossPagesAndRevisions(t *testing.T) {
	for _, tt := range []struct {
		name, body string
		want       map[string]int64
	}{
		{"older visible page", `{"team_id":"team-1","event_ids":["older"]}`, map[string]int64{"older": 20}},
		{"late acknowledgement of earlier revision", `{"team_id":"team-1","event_ids":["newer"],"seen_at":{"newer":25}}`, map[string]int64{"newer": 25}},
		{"client clock cannot acknowledge a future revision", `{"team_id":"team-1","event_ids":["newer"],"seen_at":{"newer":40}}`, map[string]int64{"newer": 30}},
		{"implicit selection stays limited to current window", `{"team_id":"team-1"}`, map[string]int64{"newer": 30}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			api := &plugintest.API{}
			p := newTestPlugin(t, api, &configuration{MaxEventsDisplayed: "1"})
			api.On("GetTeamMember", "team-1", "viewer").Return(&model.TeamMember{TeamId: "team-1", UserId: "viewer"}, (*model.AppError)(nil))
			api.On("KVGet", globalIndexKey("team-1")).Return([]byte(`["newer","older"]`), (*model.AppError)(nil))
			for id, ts := range map[string]int64{"newer": 30, "older": 20} {
				b, err := json.Marshal(Event{ID: id, TeamID: "team-1", Timestamp: ts})
				require.NoError(t, err)
				api.On("KVGet", eventKey(id)).Return(b, (*model.AppError)(nil)).Maybe()
			}
			key := readStateKey("viewer", "team-1")
			api.On("KVGet", key).Return([]byte(nil), (*model.AppError)(nil))
			api.On("KVCompareAndSet", key, []byte(nil), mock.AnythingOfType("[]uint8")).Return(true, (*model.AppError)(nil)).Maybe()
			req := httptest.NewRequest(http.MethodPost, "/api/v1/events/read", strings.NewReader(tt.body))
			req.Header.Set("Mattermost-User-ID", "viewer")
			rec := httptest.NewRecorder()
			p.router.ServeHTTP(rec, req)
			require.Equal(t, http.StatusOK, rec.Code)
			var state TimelineReadState
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &state))
			require.Equal(t, tt.want, state.SeenEvents)
			api.AssertExpectations(t)
		})
	}
}

func TestReadAcknowledgementRejectsInvalidRevisionsBeforeStoreAccess(t *testing.T) {
	for _, body := range []string{
		`{"team_id":"team","seen_at":{"event":1}}`,
		`{"team_id":"team","event_ids":["event"],"seen_at":{"another":1}}`,
		`{"team_id":"team","event_ids":["event"],"seen_at":{"event":0}}`,
	} {
		api := &plugintest.API{}
		p := newTestPlugin(t, api, &configuration{})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/events/read", strings.NewReader(body))
		req.Header.Set("Mattermost-User-ID", "viewer")
		res := httptest.NewRecorder()
		p.router.ServeHTTP(res, req)
		require.Equal(t, http.StatusBadRequest, res.Code)
	}
}

func TestReadStateWithLargeRetentionKeepsSeenRevisions(t *testing.T) {
	state := emptyTimelineReadState()
	state.SeenEvents["visible"] = 20
	require.False(t, pruneSeenEvents(&state, math.MaxInt))
	require.Equal(t, int64(20), state.SeenEvents["visible"])
}
