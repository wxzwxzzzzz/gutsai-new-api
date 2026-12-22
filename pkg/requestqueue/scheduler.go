package requestqueue

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"
)

var (
	ErrFull         = errors.New("request queue is full")
	ErrUserFull     = errors.New("user request queue is full")
	ErrTimeout      = errors.New("request queue wait timed out")
	ErrReconfigured = errors.New("request queue configuration changed")
)

const (
	mediumBudget = 256 << 20
	largeBudget  = 512 << 20
	unknownSize  = 128 << 20 // Fallback when the caller has no decompressed size bound.
)

// Stats reports current occupancy across both lanes and normal requests.
// EffectiveLimit applies only to large/unknown. Counters span configurations;
// AverageWaitMS covers only successful admissions that actually waited.
type Stats struct {
	Active                int     `json:"active"`
	Waiting               int     `json:"waiting"`
	WaitingUsers          int     `json:"waiting_users"`
	Admitted              int64   `json:"admitted"`
	Rejected              int64   `json:"rejected"`
	Cancelled             int64   `json:"cancelled"`
	TimedOut              int64   `json:"timed_out"`
	AverageWaitMS         float64 `json:"average_wait_ms"`
	AvailableMiB          int     `json:"available_mib"` // Older clients display the smaller headroom.
	HostAvailableMiB      int     `json:"host_available_mib"`
	ContainerAvailableMiB int     `json:"container_available_mib"`
	EffectiveTotal        int     `json:"effective_total"`
	EffectiveHeavy        int     `json:"effective_heavy"`
	BodyBudgetMiB         int64   `json:"body_budget_mib"`
	EffectiveLimit        int     `json:"effective_limit"`
	Normal                int     `json:"normal"`
	Medium                int     `json:"medium"`
	Large                 int     `json:"large"`
	Unknown               int     `json:"unknown"`
	TopUserID             int     `json:"top_user_id"`
	TopActive             int     `json:"top_active"`
}

// Scheduler serializes configuration, queue membership and admission under one
// lock. It owns no goroutines: callers wait on their own context and timer.
type Scheduler struct {
	mu           sync.RWMutex
	cfg          Config
	changed      chan struct{}
	guard        memoryGuard
	chargedMiB   int64
	heavyWaiting int
	medium       lane
	large        lane
	active       userCounts
	order        []int // each waiting user once; rotate after a successful turn
	queues       map[int][]*waiter
	stats        Stats
	waited       int64
}

type userCounts map[int]int

func (c userCounts) add(id, delta int) {
	c[id] += delta
	if c[id] == 0 {
		delete(c, id)
	}
}

// Only resource budgets are per size class. Slots, waiting room and the
// per-account cap all belong to the scheduler, not to an individual lane.
type lane struct {
	budget, used int64
	inFlight     int
}

type waiter struct {
	permit *Permit
	limit  int
	wake   chan struct{}
}

// Permit is owned by one admitted request. Release it when the request ends.
type Permit struct {
	Wait      time.Duration // Zero only for requests that never entered a queue.
	released  bool          // guarded by s.mu, as are the size and lane
	s         *Scheduler
	lane      *lane
	user      int
	size      int64
	chargeMiB int64
	class     string
}

func New(cfg Config) *Scheduler {
	s := &Scheduler{
		active: make(userCounts),
		queues: make(map[int][]*waiter),
		medium: lane{budget: mediumBudget},
		large:  lane{budget: largeBudget},
	}
	s.Configure(cfg)
	return s
}

// Config returns an immutable snapshot.
func (s *Scheduler) Config() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cfg
}

// Configure invalidates old admission decisions without turning the backlog into
// a burst of unguarded traffic. Already admitted requests keep their charges.
func (s *Scheduler) Configure(cfg Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.changed != nil {
		if s.cfg == cfg {
			return
		}
		close(s.changed)
	}
	s.changed = make(chan struct{})
	s.cfg = cfg
	s.heavyWaiting = 0
	s.stats.Waiting = 0
	s.order = nil
	clear(s.queues)
	if cfg.Mode == "off" {
		s.guard = memoryGuard{}
	} else if !s.guard.at.IsZero() {
		// Changing an unrelated option must not undo a pressure downshift.
		target := memoryLimits(s.guard.sample, cfg.MaxConcurrent)
		s.guard.current = s.guard.current.intersect(target)
		s.guard.previousTarget = target
	}
}

// Acquire takes a declared byte size, or the decompressed upper bound for
// unknown requests. A negative size is always treated as unknown. The caller
// must release every successful permit, even if ctx is subsequently cancelled.
func (s *Scheduler) Acquire(ctx context.Context, userID int, class string, size int64) (*Permit, error) {
	return s.acquire(ctx, userID, 0, class, size, nil)
}

// AcquireIfCurrent checks the snapshot used for classification in
// the same critical section that admits or enqueues the request.
func (s *Scheduler) AcquireIfCurrent(ctx context.Context, userID, userLimit int, class string, size int64, expected Config) (*Permit, error) {
	return s.acquire(ctx, userID, userLimit, class, size, &expected)
}

func (s *Scheduler) acquire(ctx context.Context, userID, userLimit int, class string, size int64, expected *Config) (*Permit, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if expected != nil && s.cfg != *expected {
		s.stats.Rejected++
		return nil, ErrReconfigured
	}
	if err := ctx.Err(); err != nil {
		if s.cfg.Mode != "off" {
			s.stats.Cancelled++
		}
		return nil, err
	}
	if s.cfg.Mode == "off" {
		return &Permit{}, nil
	}

	if size < 0 {
		class = "unknown"
	}
	var l *lane
	switch class {
	case "normal":
		// Ordinary traffic has no lane-specific byte cap.
	case "medium":
		l = &s.medium
	case "large":
		l = &s.large
	default:
		class, l = "unknown", &s.large
		if size <= 0 {
			size = unknownSize
		}
	}
	// Charge the full bound even when the lane treats an upload as exclusive.
	charge := bodyChargeMiB(size)
	if l != nil {
		// Charge at least one byte and at most the entire lane. Oversized
		// requests can therefore run alone without overflowing the sum.
		size = min(l.budget, max(1, size))
	}
	p := &Permit{s: s, lane: l, user: userID, size: size, class: class, chargeMiB: charge}
	if s.cfg.Mode == "enforce" {
		var err error
		p.Wait, err = s.waitLocked(ctx, p, s.userLimit(userLimit))
		if err != nil {
			switch err {
			case ErrTimeout:
				s.stats.TimedOut++
			case context.Canceled, context.DeadlineExceeded:
				s.stats.Cancelled++
			default:
				s.stats.Rejected++
			}
			return nil, err
		}
	}
	s.changeActive(p, 1)
	s.stats.Admitted++
	if p.Wait > 0 {
		s.waited++
		s.stats.AverageWaitMS += (float64(p.Wait)/float64(time.Millisecond) - s.stats.AverageWaitMS) / float64(s.waited)
	}
	return p, nil
}

func (s *Scheduler) userLimit(override int) int {
	if override < 1 || override > maxPerUserConcurrency {
		return s.cfg.PerUser
	}
	return override
}

// UpdateUserLimit applies an admin change to requests already waiting in this
// process. Running streams are never interrupted. No idle user state is kept.
func (s *Scheduler) UpdateUserLimit(id, override int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range s.queues[id] {
		w.limit = s.userLimit(override)
	}
	s.wakeNext()
}

// WithinUserLimit checks the latest limit after waiting, including edits
// from another instance. The permit already counts toward this user's total.
func (p *Permit) WithinUserLimit(override int) bool {
	s := p.s
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.active[p.user] <= s.userLimit(override)
}

// Return the first eligible FIFO head in round-robin order. A capped user
// cannot strand other users. A byte-starved head reserves its own class's
// turn, but must not freeze unrelated traffic when the memory guard pauses it.
// A new arrival, if supplied, is always considered last.
func (s *Scheduler) next(arrival *waiter) *waiter {
	ceiling := s.limits(time.Now())
	if s.stats.Active >= ceiling.total {
		return nil
	}
	blocked := make(map[*lane]bool, 2)
	for i := range len(s.order) + 1 {
		w := arrival
		if i < len(s.order) {
			w = s.queues[s.order[i]][0]
		} else if w == nil || len(s.queues[w.permit.user]) > 0 {
			return nil
		}
		p := w.permit
		if s.active[p.user] >= w.limit {
			continue
		}
		l := p.lane
		if l != nil && (s.medium.inFlight+s.large.inFlight >= ceiling.heavy || (l == &s.large && l.inFlight >= ceiling.large)) {
			continue
		}
		if s.cfg.MemoryGuard {
			// Keep room for one ordinary upload, even when existing streams
			// exceed a newly reduced budget. Larger bodies always pay in full.
			reserved := l == nil && s.stats.Normal == 0 && p.chargeMiB <= 8
			if p.chargeMiB > ceiling.bodyMiB {
				continue // Can't fit even alone; do not block a smaller user's request.
			}
			if !reserved && p.chargeMiB > ceiling.bodyMiB-s.chargedMiB {
				if l != nil {
					blocked[l] = true
				}
				continue
			}
		}
		if l != nil && (blocked[l] || p.size > l.budget-l.used) {
			blocked[l] = true
			continue
		}
		return w
	}
	return nil
}

// A wake is a hint, never a reservation. The receiving goroutine rechecks its
// turn, deadline and capacity under the lock before charging a single byte.
func (s *Scheduler) wakeNext() {
	if s.stats.Waiting == 0 {
		return
	}
	if w := s.next(nil); w != nil {
		select {
		case w.wake <- struct{}{}:
		default:
		}
	}
}

// waitLocked returns with the lock held, including on cancellation or timeout.
func (s *Scheduler) waitLocked(ctx context.Context, p *Permit, limit int) (time.Duration, error) {
	w := &waiter{permit: p, limit: limit}
	if s.next(w) == w {
		return 0, nil
	}
	if s.stats.Waiting >= s.cfg.MaxWaiting {
		return 0, ErrFull
	}
	id := p.user
	// Reserve space for at least one other user whenever the queue has room.
	if len(s.queues[id]) >= (s.cfg.MaxWaiting+1)/2 {
		return 0, ErrUserFull
	}
	// Keep the last waiting place for ordinary traffic too. A one-place
	// queue is always shared, otherwise heavy traffic could never wait.
	if s.cfg.MemoryGuard && p.lane != nil && s.cfg.MaxWaiting > 1 && s.heavyWaiting >= s.cfg.MaxWaiting-1 {
		return 0, ErrFull
	}
	w.wake = make(chan struct{}, 1)
	if len(s.queues[id]) == 0 {
		s.order = append(s.order, id)
	}
	s.queues[id] = append(s.queues[id], w)
	s.stats.Waiting++
	if p.lane != nil {
		s.heavyWaiting++
	}
	changed := s.changed
	timeout := time.Duration(s.cfg.WaitSeconds) * time.Second
	start := time.Now()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		s.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-timer.C:
		case <-changed:
		case <-w.wake:
		}
		s.mu.Lock()
		elapsed := time.Since(start)
		err := ctx.Err()
		if s.changed != changed {
			// Configure already detached this entire generation of waiters.
			if err != nil {
				return 0, err
			}
			return 0, ErrReconfigured
		}
		if err == nil && elapsed >= timeout {
			err = ErrTimeout
		}
		if err == nil && s.next(nil) != w {
			continue
		}

		s.dequeue(id, w, err == nil)
		if err != nil {
			s.wakeNext()
			return 0, err
		}
		// Callers use Wait to distinguish queued admissions for revalidation,
		// even when a release happens within the same clock tick.
		return max(elapsed, time.Nanosecond), nil
	}
}

// Only successful admission consumes the user's round-robin turn. A cancelled
// waiter may be anywhere in its FIFO and must not penalize its siblings.
func (s *Scheduler) dequeue(id int, w *waiter, admitted bool) {
	q := s.queues[id]
	i := slices.Index(q, w)
	q = slices.Delete(q, i, i+1)
	s.stats.Waiting--
	if w.permit.lane != nil {
		s.heavyWaiting--
	}
	if len(q) == 0 {
		delete(s.queues, id)
	} else {
		s.queues[id] = q
		if !admitted {
			return
		}
	}
	i = slices.Index(s.order, id)
	s.order = slices.Delete(s.order, i, i+1)
	if len(q) != 0 {
		s.order = append(s.order, id)
	}
}

func (s *Scheduler) changeActive(p *Permit, delta int) {
	s.active.add(p.user, delta)
	s.stats.Active += delta
	s.changeReservation(p, delta)
	s.wakeNext()
}

func bodyChargeMiB(size int64) int64 {
	return 1 + ((max(1, size) - 1) >> 20)
}

func (s *Scheduler) changeReservation(p *Permit, delta int) {
	s.chargedMiB += int64(delta) * p.chargeMiB
	switch p.class {
	case "normal":
		s.stats.Normal += delta
	case "medium":
		s.stats.Medium += delta
	case "large":
		s.stats.Large += delta
	case "unknown":
		s.stats.Unknown += delta
	}
	if l := p.lane; l != nil {
		l.inFlight += delta
		l.used += int64(delta) * p.size
	}
}

// ConfirmDecodedSize replaces an unknown upload's worst-case reservation only
// after a bounded read succeeds. Never release a global or per-user slot here:
// the upstream request may still be streaming. Logs retain the admission class.
func (p *Permit) ConfirmDecodedSize(size int64, cfg Config) {
	if p == nil || p.s == nil || size < 0 || !cfg.MemoryGuard {
		return
	}
	s := p.s
	s.mu.Lock()
	defer s.mu.Unlock()
	if p.released || p.class != "unknown" || s.cfg != cfg || bodyChargeMiB(size) > p.chargeMiB {
		return
	}
	class := cfg.Classify(size, false)
	l := &s.large
	switch class {
	case "normal":
		l = nil
	case "medium":
		// If the medium lane is full, keep the conservative reservation.
		// Never queue again with the decoded body already in memory.
		if size > s.medium.budget-s.medium.used {
			return
		}
		l = &s.medium
	}
	s.changeReservation(p, -1)
	p.class, p.lane, p.chargeMiB = class, l, bodyChargeMiB(size)
	p.size = size
	if l != nil {
		p.size = min(size, l.budget)
	}
	s.changeReservation(p, 1)
	s.wakeNext()
}

// Release is safe to call more than once, including from concurrent paths.
func (p *Permit) Release() {
	if p == nil || p.s == nil {
		return
	}
	p.s.mu.Lock()
	defer p.s.mu.Unlock()
	if !p.released {
		p.released = true
		p.s.changeActive(p, -1)
	}
}

func (s *Scheduler) Stats() Stats { return s.Snapshot().Stats }

// Snapshot captures limits and utilization under the same configuration.
func (s *Scheduler) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := s.stats
	now := time.Now()
	ceiling := s.limits(now)
	out.EffectiveTotal, out.EffectiveHeavy, out.EffectiveLimit = ceiling.total, ceiling.heavy, ceiling.large
	out.BodyBudgetMiB = ceiling.bodyMiB
	out.HostAvailableMiB, out.ContainerAvailableMiB = -1, -1
	if !s.guard.at.IsZero() && now.Sub(s.guard.at) <= maxSampleAge {
		out.HostAvailableMiB = s.guard.sample.HostMiB
		if s.guard.sample.LimitMiB > 0 {
			out.ContainerAvailableMiB = s.guard.sample.ContainerMiB
		}
	}
	out.AvailableMiB = out.HostAvailableMiB
	if out.ContainerAvailableMiB >= 0 {
		out.AvailableMiB = min(out.AvailableMiB, out.ContainerAvailableMiB)
	}
	out.WaitingUsers = len(s.queues)
	for id, count := range s.active {
		if count > out.TopActive || (count == out.TopActive && id < out.TopUserID) {
			out.TopUserID, out.TopActive = id, count
		}
	}
	return Snapshot{Config: s.cfg, Stats: out}
}
