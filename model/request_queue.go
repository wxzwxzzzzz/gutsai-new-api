package model

import (
	"context"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/requestqueue"
	"github.com/gin-gonic/gin"
)

// RequestQueueGroupEligible uses the same source as channel selection. An
// empty group or even one other enabled fallback makes the group ineligible.
// Do not guess the eventual route from an untrusted model name or HTTP header.
func RequestQueueGroupEligible(ctx context.Context, group string, allowed []int) (bool, error) {
	if group == "" || group == "auto" || len(allowed) == 0 {
		return false, nil
	}
	if common.MemoryCacheEnabled {
		channelSyncLock.RLock()
		defer channelSyncLock.RUnlock()
		found := false
		for _, ids := range group2model2channels[group] {
			for _, id := range ids {
				if !slices.Contains(allowed, id) {
					return false, nil
				}
				found = true
			}
		}
		return found, nil
	}
	// At most len(allowed)+1 distinct IDs are needed to disprove exclusivity.
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var ids []int
	// Use GORM's qualified, dialect-aware quoting for the reserved group column.
	// A stale ability alone must not make a disabled channel eligible.
	err := DB.WithContext(ctx).Model(&Ability{}).
		Joins("JOIN channels ON channels.id = abilities.channel_id AND channels.status = ?", common.ChannelStatusEnabled).
		Where(&Ability{Group: group, Enabled: true}).
		Distinct("abilities.channel_id").Limit(len(allowed)+1).Pluck("abilities.channel_id", &ids).Error
	if err != nil || len(ids) == 0 {
		return false, err
	}
	for _, id := range ids {
		if !slices.Contains(allowed, id) {
			return false, nil
		}
	}
	return true, nil
}

// Only the actual wait is public. Keep queue classification and request sizes
// in admin_info; don't add a consume/error record just because a client waited.
func withRequestQueueInfo(c *gin.Context, other *LogOther) *LogOther {
	v, ok := c.Get(requestqueue.LogKey)
	info, valid := v.(*requestqueue.Observation)
	if !ok || !valid || info == nil {
		return other
	}
	if other == nil {
		other = NewLogOther()
	}
	other.SetAdmin("request_queue", *info)
	if info.Mode == "enforce" && info.WaitMS != nil {
		other.SetPublic("queue_wait_ms", *info.WaitMS)
	}
	return other
}
