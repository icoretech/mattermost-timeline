package main

import (
	"crypto/sha256"
	"fmt"
	"unicode/utf8"

	"github.com/mattermost/mattermost/server/public/model"
)

func extIDKey(teamID, externalID string) string {
	key := extIDKeyPrefix + teamID + ":" + externalID
	if utf8.RuneCountInString(key) <= model.KeyValueKeyMaxRunes {
		return key // Preserve every key accepted by previous versions.
	}
	return fmt.Sprintf("ext_id_hash:%x", sha256.Sum256([]byte(key)))
}
