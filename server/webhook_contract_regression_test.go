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

func TestWebhookBatchKeepsValidSiblingAfterItemDecodeFailure(t *testing.T) {
	const list = `[{"title":42},{"title":"Sample build","team_id":"aaaaaaaaaaaaaaaaaaaaaaaaaa"},{"title":"Bad field","custom_fields":[{"name":"stage","label":null,"value":"ready"}]}]`
	for _, tc := range []struct{ name, body string }{{"array", list}, {"envelope", `{"events":` + list + `}`}} {
		t.Run(tc.name, func(t *testing.T) {
			api := &plugintest.API{}
			p := newTestPlugin(t, api, &configuration{WebhookSecret: "sample-secret", MaxEventsStored: "100"})
			expectWebhookEventCreate(api, "aaaaaaaaaaaaaaaaaaaaaaaaaa")
			req := httptest.NewRequest(http.MethodPost, "/webhook/batch", strings.NewReader(tc.body))
			req.Header.Set("X-Webhook-Secret", "sample-secret")
			rec := httptest.NewRecorder()
			p.router.ServeHTTP(rec, req)
			require.Equal(t, http.StatusMultiStatus, rec.Code, rec.Body.String())
			var reply BatchWebhookResponse
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &reply))
			require.Len(t, reply.Results, 3)
			for i, status := range []int{http.StatusBadRequest, http.StatusCreated, http.StatusBadRequest} {
				require.Equal(t, i, reply.Results[i].Index)
				require.Equal(t, status, reply.Results[i].Status)
			}
			require.Equal(t, "Sample build", reply.Results[1].Event.Title)
			api.AssertExpectations(t)
		})
	}
}

func TestWebhookLinkRejectsMalformedURL(t *testing.T) {
	err := validateWebhookLink(EventLink{URL: "https://example.com/report%zz"})
	require.NotNil(t, err)
	require.Equal(t, http.StatusBadRequest, err.status)
}

func TestStoredNullWebhookTokensIsNotAnEmptyTokenList(t *testing.T) {
	_, err := parseWebhookTokenConfigs("null")
	require.Error(t, err)
}

func TestWebhookResolvesIDShapedChannelNameWhenIDIsMissing(t *testing.T) {
	const teamID = "aaaaaaaaaaaaaaaaaaaaaaaaaa"
	const name = "abcdefghijklmnopqrstuvwxyz"
	const channelID = "cccccccccccccccccccccccccc"
	api := &plugintest.API{}
	p := newTestPlugin(t, api, &configuration{})
	api.On("GetChannel", name).Return((*model.Channel)(nil), model.NewAppError("test", "missing", nil, "", http.StatusNotFound)).Once()
	api.On("GetChannelByName", teamID, name, false).Return(&model.Channel{Id: channelID, TeamId: teamID, Type: model.ChannelTypeOpen}, (*model.AppError)(nil)).Once()

	resolved, err := p.resolveWebhookChannelID(teamID, name)
	require.Nil(t, err)
	require.Equal(t, channelID, resolved)
	api.AssertExpectations(t)
}

func TestWebhookExternalIDFitsMattermostKeyContract(t *testing.T) {
	const teamID = "aaaaaaaaaaaaaaaaaaaaaaaaaa"
	short := "a"
	limit := strings.Repeat("x", model.KeyValueKeyMaxRunes-len("ext_id::")-len(teamID))
	for _, externalID := range []string{short, limit, strings.Repeat("界", maxWebhookExternalIDLength)} {
		key := extIDKey(teamID, externalID)
		record := &model.PluginKeyValue{PluginId: "sample-plugin", Key: key}
		require.Nil(t, record.IsValid(), "valid webhook external_id must produce a key accepted by Mattermost")
		if externalID == limit || externalID == short {
			require.Equal(t, "ext_id:"+teamID+":"+externalID, key, "preserve existing mappings")
		}
	}
	long := strings.Repeat("x", maxWebhookExternalIDLength)
	require.NotEqual(t, extIDKey(teamID, long), extIDKey(teamID, strings.Repeat("y", maxWebhookExternalIDLength)))
	require.NotEqual(t, extIDKey(teamID, long), extIDKey("bbbbbbbbbbbbbbbbbbbbbbbbbb", long))
}

func TestWebhookUpdateRetainsLegacySingleLinkWhenMerging(t *testing.T) {
	existing := &Event{Link: "https://example.com/job"}
	applyWebhookUpdate(existing, WebhookPayload{Title: "Sample build"}, "info", []EventLink{{URL: "https://example.com/artifact"}})
	require.Equal(t, []EventLink{{URL: "https://example.com/job"}, {URL: "https://example.com/artifact"}}, existing.Links)
}
