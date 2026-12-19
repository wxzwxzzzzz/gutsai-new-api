package model

import (
	"github.com/QuantumNous/new-api/pkg/requestqueue"
	"github.com/gin-gonic/gin"
)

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
