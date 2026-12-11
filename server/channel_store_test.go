package main

import (
	"math"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestMergeUniqueIDsKeepsPrimaryOrder(t *testing.T) {
	ids := mergeUniqueIDs(
		[]string{"evt-2", "evt-1"},
		[]string{"evt-3", "evt-2", "evt-0"},
	)

	assert.Equal(t, []string{"evt-2", "evt-1", "evt-3", "evt-0"}, ids)
}

func TestPaginateEventsBounds(t *testing.T) {
	events := []Event{
		{ID: "evt-3"},
		{ID: "evt-2"},
		{ID: "evt-1"},
	}

	page := paginateEvents(events, len(events), 1, 5)

	assert.Equal(t, []Event{{ID: "evt-2"}, {ID: "evt-1"}}, page)
	assert.Empty(t, paginateEvents(events, len(events), 4, 1))
	assert.Equal(t, events[1:], paginateEvents(events, len(events), 1, math.MaxInt))
}
