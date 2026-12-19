package requestqueue

import (
	"context"
	"time"

	"github.com/QuantumNous/new-api/common"
)

// Monitor samples independently of incoming requests so a lane paused at zero
// can resume even if no new traffic arrives. Never query Sub2API on the hot path.
func (s *Scheduler) Monitor(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		if s.Config().Mode != "off" {
			s.SetAvailableMiB(common.AvailableMemoryMiB())
		} else {
			s.SetAvailableMiB(-1)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
