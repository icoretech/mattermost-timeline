package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
	"github.com/stretchr/testify/require"
)

// Two independent plugin instances share the same atomic KV operations, just as
// they do on Mattermost cluster nodes. The test only fakes the storage boundary.
type mutationKV struct {
	plugin.API
	mu        sync.Mutex
	items     map[string][]byte
	published []string
	audiences []model.WebsocketBroadcast
	messages  []map[string]any
	contended chan struct{}
}

func (m *mutationKV) GetTeamMember(teamID, userID string) (*model.TeamMember, *model.AppError) {
	return &model.TeamMember{TeamId: teamID, UserId: userID}, nil
}
func (m *mutationKV) KVGet(key string) ([]byte, *model.AppError) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return bytes.Clone(m.items[key]), nil
}
func (m *mutationKV) KVSetWithOptions(key string, value []byte, opts model.PluginKVSetOptions) (bool, *model.AppError) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if opts.Atomic && !bytes.Equal(m.items[key], opts.OldValue) {
		if m.contended != nil && strings.HasPrefix(key, "mutex_timeline_events_") {
			close(m.contended)
			m.contended = nil
		}
		return false, nil
	}
	if value == nil {
		delete(m.items, key)
	} else {
		m.items[key] = bytes.Clone(value)
	}
	return true, nil
}
func (m *mutationKV) KVSet(key string, value []byte) *model.AppError {
	_, err := m.KVSetWithOptions(key, value, model.PluginKVSetOptions{})
	return err
}
func (m *mutationKV) KVDelete(key string) *model.AppError { return m.KVSet(key, nil) }
func (m *mutationKV) KVCompareAndSet(key string, oldValue, newValue []byte) (bool, *model.AppError) {
	return m.KVSetWithOptions(key, newValue, model.PluginKVSetOptions{Atomic: true, OldValue: oldValue})
}
func (m *mutationKV) KVCompareAndDelete(key string, oldValue []byte) (bool, *model.AppError) {
	return m.KVCompareAndSet(key, oldValue, nil)
}
func (m *mutationKV) PublishWebSocketEvent(name string, payload map[string]any, target *model.WebsocketBroadcast) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.published = append(m.published, name)
	m.audiences = append(m.audiences, *target)
	m.messages = append(m.messages, payload)
}
func mutationPlugin(kv plugin.API, maxEvents int) *Plugin {
	p := &Plugin{store: NewEventStore(kv, maxEvents)}
	p.SetAPI(kv)
	return p
}
func TestPrunedExternalIDCanBePublishedAgain(t *testing.T) {
	kv := &mutationKV{items: map[string][]byte{}}
	p := mutationPlugin(kv, 1)
	request := validatedWebhookRequest{teamID: "t", credential: webhookCredential{Legacy: true}, payload: WebhookPayload{Title: "hello", ExternalID: "first"}}
	first, _, err := p.ingestWebhookEvent(t.Context(), request)
	require.Nil(t, err)
	second := request
	second.payload.ExternalID = "second"
	_, _, err = p.ingestWebhookEvent(t.Context(), second)
	require.Nil(t, err)
	data, _ := kv.KVGet(extIDKey("t", "first"))
	require.Nil(t, data)
	again, status, err := p.ingestWebhookEvent(t.Context(), request)
	require.Nil(t, err)
	require.Equal(t, http.StatusCreated, status)
	require.NotEqual(t, first.ID, again.ID)
}
func TestWebhookWritesSerializeAcrossNodesAndNotifyOldScope(t *testing.T) {
	kv := &mutationKV{items: map[string][]byte{}}
	node1, node2 := mutationPlugin(kv, 50), mutationPlugin(kv, 50)
	req := validatedWebhookRequest{teamID: "team", credential: webhookCredential{Legacy: true}, payload: WebhookPayload{ExternalID: "deploy", Title: "started"}}
	first, _, err := node1.ingestWebhookEvent(t.Context(), req)
	require.Nil(t, err)
	// Force wall time behind the saved timestamp (clock skew or two writes in one millisecond).
	event, _ := node1.store.GetEvent(first.ID)
	event.Timestamp = time.Now().Add(time.Second).UnixMilli()
	raw, _ := json.Marshal(event)
	require.Nil(t, kv.KVSet(eventKey(event.ID), raw))
	contended := make(chan struct{})
	kv.contended = contended
	done := make(chan struct{})
	unlock, lockErr := node1.lockTeamWrites(t.Context(), "team")
	require.NoError(t, lockErr)
	var result ClientEvent
	var updateStatus int
	var updateErr *webhookHandlerError
	req.payload.Channels = []string{"release"}
	go func() {
		defer close(done)
		result, updateStatus, updateErr = node2.ingestWebhookEvent(t.Context(), req)
	}()
	select {
	case <-contended:
	case <-time.After(5 * time.Second):
		unlock()
		<-done
		t.Fatal("second node did not contend on the team lock")
	}
	// A real reaction commits on node one while node two waits for the team transaction.
	reaction, reactionErr := node1.store.AddReaction(event.ID, "eyes", "viewer")
	unlock()
	require.NoError(t, reactionErr)
	<-done
	require.Nil(t, updateErr)
	require.Equal(t, http.StatusOK, updateStatus)
	require.Equal(t, first.ID, result.ID)
	current, _ := node1.store.GetEvent(first.ID)
	require.Equal(t, reaction.Reactions, current.Reactions)
	require.Greater(t, current.Timestamp, event.Timestamp)
	require.Equal(t, []string{"new_event", "removed_event", "updated_event"}, kv.published)
	require.Equal(t, "team", kv.audiences[1].TeamId)
	require.Equal(t, "release", kv.audiences[2].ChannelId)
	require.Equal(t, map[string]any{"team_id": "team", "event_id": first.ID, "channel_id": ""}, kv.messages[1])
	_, _, teamErr := node1.ingestWebhookEvent(t.Context(), req)
	require.Nil(t, teamErr)
	require.Equal(t, []string{"new_event", "removed_event", "updated_event", "updated_event"}, kv.published)
}
