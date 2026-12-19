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
	recoveryMiB  = 128
)

// Stats reports current occupancy across both lanes and normal requests.
// EffectiveLimit applies only to large/unknown. Counters span configurations;
// AverageWaitMS covers only successful admissions that actually waited.
type Stats struct {
	Active         int     `json:"active"`
	Waiting        int     `json:"waiting"`
	WaitingUsers   int     `json:"waiting_users"`
	Admitted       int64   `json:"admitted"`
	Rejected       int64   `json:"rejected"`
	Cancelled      int64   `json:"cancelled"`
	TimedOut       int64   `json:"timed_out"`
	AverageWaitMS  float64 `json:"average_wait_ms"`
	AvailableMiB   int     `json:"available_mib"`
	EffectiveLimit int     `json:"effective_limit"`
	Bypassed       int64   `json:"bypassed"`
	Normal         int     `json:"normal"`
	Medium         int     `json:"medium"`
	Large          int     `json:"large"`
	Unknown        int     `json:"unknown"`
	TopUserID      int     `json:"top_user_id"`
	TopActive      int     `json:"top_active"`
}

// Scheduler serializes configuration, queue membership and admission under one
// lock. It owns no goroutines: callers wait on their own context and timer.
type Scheduler struct {
	mu         sync.RWMutex
	cfg        Config
	changed    chan struct{}
	guardLimit int
	medium     lane
	large      lane
	active     userCounts
	stats      Stats
	waited     int64
}

type userCounts map[int]int

func (c userCounts) add(id, delta int) {
	c[id] += delta
	if c[id] == 0 {
		delete(c, id)
	}
}

// Each lane has independent slots, bytes, per-user limits and waiting room.
// order contains each waiting user once. Only the head of their FIFO can run.
type lane struct {
	budget, used   int64
	limit, perUser int
	active         userCounts
	inFlight       int
	waiting        int
	order          []int
	queues         map[int][]*waiter
}

type waiter struct {
	bytes int64
	wake  chan struct{}
}

// Permit is owned by one admitted request. Release it when the request ends.
type Permit struct {
	Wait  time.Duration // Zero only for requests that never entered a queue.
	once  sync.Once
	s     *Scheduler
	lane  *lane
	user  int
	size  int64
	class string
}

func New(cfg Config) *Scheduler {
	s := &Scheduler{
		guardLimit: 1,
		stats:      Stats{AvailableMiB: -1},
		active:     make(userCounts),
		medium:     lane{budget: mediumBudget, active: make(userCounts), queues: make(map[int][]*waiter)},
		large:      lane{budget: largeBudget, active: make(userCounts), queues: make(map[int][]*waiter)},
	}
	s.Configure(cfg)
	return s
}

// Config returns a snapshot. Groups and ChannelIDs are shared, immutable slices;
// callers must not modify them. They remain valid across Configure calls.
func (s *Scheduler) Config() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cfg
}

// Configure invalidates old routing decisions without turning the backlog into
// a burst of unguarded traffic. Already admitted requests keep their charges.
func (s *Scheduler) Configure(cfg Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.changed != nil {
		if s.cfg.Equal(cfg) {
			return
		}
		close(s.changed)
	}
	s.changed = make(chan struct{})
	cfg.Groups = slices.Clone(cfg.Groups)
	cfg.ChannelIDs = slices.Clone(cfg.ChannelIDs)
	s.cfg = cfg
	for _, l := range []*lane{&s.medium, &s.large} {
		l.limit = cfg.MaxConcurrent
		l.perUser = max(1, cfg.PerUser)
		l.waiting = 0
		l.order = nil
		clear(l.queues)
	}
	if cfg.MemoryGuard {
		s.large.limit = min(cfg.MaxConcurrent, s.guardLimit)
	}
}

// SetAvailableMiB applies downward steps immediately. After a known sample,
// each upward step needs 128 MiB of headroom beyond its 1/2/3 GiB boundary.
func (s *Scheduler) SetAvailableMiB(mib int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	mib = max(-1, mib)
	if mib == s.stats.AvailableMiB {
		return
	}
	limit := 1
	if mib >= 0 {
		limit = min(3, mib/1024)
		if s.stats.AvailableMiB >= 0 && limit > s.guardLimit {
			limit = max(s.guardLimit, min(3, (mib-recoveryMiB)/1024))
		}
	}
	s.stats.AvailableMiB = mib
	s.guardLimit = limit
	if s.cfg.MemoryGuard {
		previous := s.large.limit
		s.large.limit = min(s.cfg.MaxConcurrent, limit)
		if s.large.limit > previous {
			s.large.wakeNext()
		}
	}
}

// Acquire takes a declared byte size, or the decompressed upper bound for
// unknown requests. A negative size is always treated as unknown. The caller
// must release every successful permit, even if ctx is subsequently cancelled.
func (s *Scheduler) Acquire(ctx context.Context, userID int, class string, size int64) (*Permit, error) {
	return s.acquire(ctx, userID, class, size, nil)
}

// AcquireIfCurrent checks the snapshot used for routing and classification in
// the same critical section that admits or enqueues the request.
func (s *Scheduler) AcquireIfCurrent(ctx context.Context, userID int, class string, size int64, expected Config) (*Permit, error) {
	return s.acquire(ctx, userID, class, size, &expected)
}

func (s *Scheduler) acquire(ctx context.Context, userID int, class string, size int64, expected *Config) (*Permit, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if expected != nil && !s.cfg.Equal(*expected) {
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
		// Count in-flight requests without consuming either lane.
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
	if l != nil {
		// Charge at least one byte and at most the entire lane. Oversized
		// requests can therefore run alone without overflowing the sum.
		size = min(l.budget, max(1, size))
	}
	var wait time.Duration
	if l != nil && s.cfg.Mode == "enforce" {
		var err error
		wait, err = s.waitLocked(ctx, l, userID, size)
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
	p := &Permit{Wait: wait, s: s, lane: l, user: userID, size: size, class: class}
	s.changeActive(p, 1)
	s.stats.Admitted++
	if wait > 0 {
		s.waited++
		s.stats.AverageWaitMS += (float64(wait)/float64(time.Millisecond) - s.stats.AverageWaitMS) / float64(s.waited)
	}
	return p, nil
}

func (l *lane) fits(size int64) bool {
	return l.inFlight < l.limit && size <= l.budget-l.used
}

// Skip users at their concurrency cap, but don't let a stream of smaller
// requests take the bytes needed by the next user's oversized head.
func (l *lane) head() *waiter {
	for _, id := range l.order {
		if l.active[id] < l.perUser {
			return l.queues[id][0]
		}
	}
	return nil
}

// A wake is a hint, never a reservation. The receiving goroutine rechecks its
// turn, deadline and capacity under the lock before charging a single byte.
func (l *lane) wakeNext() {
	if w := l.head(); w != nil && l.fits(w.bytes) {
		select {
		case w.wake <- struct{}{}:
		default:
		}
	}
}

// waitLocked returns with the lock held, including on cancellation or timeout.
func (s *Scheduler) waitLocked(ctx context.Context, l *lane, id int, size int64) (time.Duration, error) {
	// New arrivals may pass queued users only if all of them are at their cap.
	if l.fits(size) && l.active[id] < l.perUser && l.head() == nil {
		return 0, nil
	}
	if l.waiting >= s.cfg.MaxWaiting {
		return 0, ErrFull
	}
	// Reserve space for at least one other user whenever the lane has room.
	if len(l.queues[id]) >= (s.cfg.MaxWaiting+1)/2 {
		return 0, ErrUserFull
	}
	w := &waiter{bytes: size, wake: make(chan struct{}, 1)}
	if len(l.queues[id]) == 0 {
		l.order = append(l.order, id)
	}
	l.queues[id] = append(l.queues[id], w)
	l.waiting++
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
		if err == nil && (l.head() != w || !l.fits(size)) {
			continue
		}

		l.dequeue(id, w, err == nil)
		if err != nil {
			l.wakeNext()
			return 0, err
		}
		// Callers use Wait to distinguish queued admissions for revalidation,
		// even when a release happens within the same clock tick.
		return max(elapsed, time.Nanosecond), nil
	}
}

// Only successful admission consumes the user's round-robin turn. A cancelled
// waiter may be anywhere in its FIFO and must not penalize its siblings.
func (l *lane) dequeue(id int, w *waiter, admitted bool) {
	q := l.queues[id]
	i := slices.Index(q, w)
	q = slices.Delete(q, i, i+1)
	l.waiting--
	if len(q) == 0 {
		delete(l.queues, id)
	} else {
		l.queues[id] = q
		if !admitted {
			return
		}
	}
	i = slices.Index(l.order, id)
	l.order = slices.Delete(l.order, i, i+1)
	if len(q) != 0 {
		l.order = append(l.order, id)
	}
}

func (s *Scheduler) changeActive(p *Permit, delta int) {
	s.active.add(p.user, delta)
	s.stats.Active += delta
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
		l.active.add(p.user, delta)
		l.wakeNext()
	}
}

// Release is safe to call more than once, including from concurrent paths.
func (p *Permit) Release() {
	if p == nil || p.s == nil {
		return
	}
	p.once.Do(func() {
		p.s.mu.Lock()
		defer p.s.mu.Unlock()
		p.s.changeActive(p, -1)
	})
}

// Bypass records a routing bypass without creating an active request.
func (s *Scheduler) Bypass() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.Mode != "off" {
		s.stats.Bypassed++
	}
}

func (s *Scheduler) Stats() Stats { return s.Snapshot().Stats }

// Snapshot captures limits and utilization under the same configuration.
func (s *Scheduler) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := s.stats
	out.EffectiveLimit = s.large.limit
	out.Waiting = s.medium.waiting + s.large.waiting
	out.WaitingUsers = len(s.large.queues)
	for id := range s.medium.queues {
		if _, exists := s.large.queues[id]; !exists {
			out.WaitingUsers++
		}
	}
	for id, count := range s.active {
		if count > out.TopActive || (count == out.TopActive && id < out.TopUserID) {
			out.TopUserID, out.TopActive = id, count
		}
	}
	return Snapshot{Config: s.cfg, Stats: out}
}
