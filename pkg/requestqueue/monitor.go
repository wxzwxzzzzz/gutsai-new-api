package requestqueue

import (
	"context"
	"math"
	"time"

	"github.com/QuantumNous/new-api/common"
)

const (
	sampleInterval = time.Second
	maxSampleAge   = 3 * sampleInterval
	// Allow for concurrent buffering, decoding and rewrites. These are
	// reservation weights, not an estimate of process RSS or a hard limit.
	hostBodyWeight  = 8
	localBodyWeight = 5
)

// Monitor runs even when no traffic is arriving so paused waiters can resume.
// Only the host and this process's cgroup are read, never another gateway.
func (s *Scheduler) Monitor(ctx context.Context) {
	ticker := time.NewTicker(sampleInterval)
	defer ticker.Stop()
	for {
		if s.Config().Mode != "off" {
			s.SetMemory(common.ReadQueueMemory())
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// The caps are nested: all requests, medium + large + unknown, large + unknown.
// A request still needs its user slot and its lane's independent byte budget.
type limits struct {
	total, heavy, large int
	bodyMiB             int64
}

func (l limits) intersect(other limits) limits {
	return limits{min(l.total, other.total), min(l.heavy, other.heavy), min(l.large, other.large), min(l.bodyMiB, other.bodyMiB)}
}

func fallbackLimits(maximum int) limits {
	return limits{min(2, maximum), 1, 1, unknownSize >> 20}
}

// Compare the host to GiB-sized steps, and the gateway to a fraction of its
// own quota. A 1536 MiB cgroup has a 384 MiB step, not a 1024 MiB step.
func memoryLimits(m common.QueueMemory, maximum int) limits {
	// A reserved slot is part of the maximum, never an extra permit.
	l := limits{maximum, max(1, maximum-1), maximum, math.MaxInt64}
	if m.HostMiB >= 0 {
		l = l.intersect(pressureLimits(m.HostMiB, 1024, hostBodyWeight, maximum))
	}
	if m.LimitMiB > 0 && m.ContainerMiB >= 0 {
		step := min(512, max(128, m.LimitMiB/4))
		l = l.intersect(pressureLimits(m.ContainerMiB, step, localBodyWeight, maximum))
	}
	if !completeSample(m) {
		l = l.intersect(fallbackLimits(maximum))
	}
	l.large = min(l.large, l.heavy)
	return l
}

func completeSample(m common.QueueMemory) bool {
	return m.HostMiB >= 0 && (m.LimitMiB == 0 || (m.LimitMiB > 0 && m.ContainerMiB >= 0))
}

func pressureLimits(free, step, weight, maximum int) limits {
	l := limits{maximum, maximum, free / step, int64(free / weight)}
	switch {
	case free < step/4:
		return limits{} // even ordinary requests wait, in-flight streams continue
	case free < step/2:
		l.total, l.heavy = 1, 0
	case free < step:
		l.total, l.heavy = min(maximum, max(2, (maximum+1)/2)), 1
	case free < 2*step:
		l.heavy = max(1, maximum/2)
	}
	return l
}

type memoryGuard struct {
	sample                  common.QueueMemory
	at                      time.Time
	current, previousTarget limits
}

// A drop applies immediately. Recovery needs two consecutive healthy samples,
// then grows by at most one slot per tick. Failed samples never lift a pause.
func (s *Scheduler) SetMemory(m common.QueueMemory) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.Mode == "off" {
		return
	}
	g := &s.guard
	now := time.Now()
	target := memoryLimits(m, s.cfg.MaxConcurrent)
	current := target
	if !g.at.IsZero() {
		old := g.effective(now, s.cfg.MaxConcurrent)
		if !completeSample(m) || !completeSample(g.sample) || now.Sub(g.at) > maxSampleAge {
			current = old.intersect(target)
		} else {
			step := limits{old.total + 1, old.heavy + 1, old.large + 1, old.bodyMiB + 64}
			current = target.intersect(g.previousTarget).intersect(step)
		}
	}
	if s.cfg.MaxConcurrent > 1 {
		current.heavy = min(current.heavy, max(0, current.total-1))
		current.large = min(current.large, current.heavy)
	}
	*g = memoryGuard{sample: m, at: now, current: current, previousTarget: target}
	s.wakeNext()
}

func (g memoryGuard) effective(now time.Time, maximum int) limits {
	if g.at.IsZero() {
		return fallbackLimits(maximum)
	}
	if now.Sub(g.at) > maxSampleAge {
		return g.current.intersect(fallbackLimits(maximum))
	}
	return g.current
}

func (s *Scheduler) limits(now time.Time) limits {
	if !s.cfg.MemoryGuard {
		maxSlots := s.cfg.MaxConcurrent
		return limits{maxSlots, maxSlots, maxSlots, -1}
	}
	return s.guard.effective(now, s.cfg.MaxConcurrent)
}
