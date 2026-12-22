package requestqueue

import (
	"context"
	"math"
	"strconv"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func schedulerConfig() Config {
	return Config{
		Mode:      "enforce",
		MediumMiB: 8, LargeMiB: 64, MaxConcurrent: 1, PerUser: 1,
		MaxWaiting: 4, WaitSeconds: 10,
	}
}

func admitNow(t *testing.T, s *Scheduler, id int, class string, size int64) *Permit {
	t.Helper()
	p, err := s.Acquire(t.Context(), id, class, size)
	require.NoError(t, err)
	require.NotNil(t, p)
	assert.Zero(t, p.Wait)
	return p
}

type acquisition struct {
	p   *Permit
	err error
}

// Inside synctest, each call establishes enqueue order without advancing time.
func submit(ctx context.Context, s *Scheduler, id int, class string, size int64) <-chan acquisition {
	return submitWithLimit(ctx, s, id, 0, class, size)
}

func submitWithLimit(ctx context.Context, s *Scheduler, id, limit int, class string, size int64) <-chan acquisition {
	result := make(chan acquisition, 1)
	go func() {
		p, err := s.AcquireIfCurrent(ctx, id, limit, class, size, s.Config())
		result <- acquisition{p, err}
	}()
	synctest.Wait()
	return result
}

func TestSchedulerSystemWideFairness(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(schedulerConfig())
		blocker := admitNow(t, s, 9, "large", 80<<20)
		a1 := submitWithLimit(t.Context(), s, 1, 32, "normal", 80)
		a2 := submitWithLimit(t.Context(), s, 1, 32, "unknown", -1)
		p, err := s.Acquire(t.Context(), 1, "large", 80<<20)
		require.ErrorIs(t, err, ErrUserFull)
		assert.Nil(t, p)
		b1 := submit(t.Context(), s, 2, "unknown", 90<<20)
		b2 := submit(t.Context(), s, 2, "medium", 20<<20)
		p, err = s.Acquire(t.Context(), 3, "unknown", -1)
		require.ErrorIs(t, err, ErrFull)
		assert.Nil(t, p)

		st := s.Stats()
		assert.Equal(t, 4, st.Waiting)
		assert.Equal(t, 2, st.WaitingUsers)
		assert.Equal(t, 1, st.Active)
		assert.Equal(t, 9, st.TopUserID)
		assert.Equal(t, 1, st.TopActive)
		assert.Equal(t, 1, st.Large)
		assert.Equal(t, int64(2), st.Rejected)
		<-time.After(500 * time.Millisecond)
		blocker.Release()
		for _, next := range []<-chan acquisition{a1, b1, a2, b2} {
			synctest.Wait()
			require.Len(t, next, 1)
			r := <-next
			require.NoError(t, r.err)
			assert.Equal(t, 500*time.Millisecond, r.p.Wait)
			assert.Equal(t, 1, s.Stats().Active)
			r.p.Release()
		}
		st = s.Stats()
		assert.Zero(t, st.Active)
		assert.Zero(t, st.TopActive)
		assert.Zero(t, st.WaitingUsers)
		assert.Zero(t, st.Waiting)
		assert.Equal(t, int64(5), st.Admitted)
		assert.Equal(t, 500.0, st.AverageWaitMS)
	})
}

func TestSchedulerOverridesShareSystemAndAccountSlots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MaxWaiting = 3, 10
		s := New(cfg)
		a, err := s.AcquireIfCurrent(t.Context(), 1, 2, "normal", 1, cfg)
		require.NoError(t, err)
		b, err := s.AcquireIfCurrent(t.Context(), 1, 2, "medium", 10<<20, cfg)
		require.NoError(t, err)
		assert.True(t, b.WithinUserLimit(2))
		assert.False(t, b.WithinUserLimit(0))
		own := submitWithLimit(t.Context(), s, 1, 2, "unknown", -1)
		other := admitNow(t, s, 2, "normal", 1)
		custom := submitWithLimit(t.Context(), s, 3, 32, "normal", 1)
		assert.Equal(t, 3, s.Stats().Active)
		assert.Equal(t, 2, s.Stats().Waiting)
		s.UpdateUserLimit(1, 0) // revert to 1 while two requests are running
		a.Release()
		third := <-custom
		require.NoError(t, third.err)
		assert.Equal(t, 1, s.Stats().Waiting)
		other.Release()
		synctest.Wait()
		assert.Empty(t, own)
		s.UpdateUserLimit(1, 2) // enlarged cap wakes an eligible queued request
		r := <-own
		require.NoError(t, r.err)
		assert.Equal(t, 3, s.Stats().Active)
		assert.Equal(t, 2, s.Stats().TopActive)
		assert.Equal(t, 1, s.Stats().Unknown)
		b.Release()
		third.p.Release()
		r.p.Release()
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerWideGlobalLimit(t *testing.T) {
	for _, maximum := range []int{512, 1024} {
		t.Run(strconv.Itoa(maximum), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				cfg := schedulerConfig()
				cfg.MaxConcurrent, cfg.MemoryGuard = maximum, true
				s := New(cfg)
				s.SetMemory(common.QueueMemory{HostMiB: 16 << 10})
				running := make([]*Permit, maximum)
				for i := range running {
					running[i] = admitNow(t, s, i+1, "normal", 1)
				}
				overflow := submit(t.Context(), s, maximum+1, "normal", 1)
				assert.Equal(t, maximum, s.Stats().Active)
				require.Equal(t, 1, s.Stats().Waiting)
				require.Empty(t, overflow)

				running[0].Release()
				synctest.Wait()
				require.Len(t, overflow, 1)
				next := <-overflow
				require.NoError(t, next.err)
				assert.Equal(t, maximum, s.Stats().Active)
				assert.Zero(t, s.Stats().Waiting)

				// Lower headroom reduces admission without interrupting a stream.
				s.SetMemory(common.QueueMemory{HostMiB: 900})
				assert.Equal(t, maximum/2, s.Stats().EffectiveTotal)
				assert.Equal(t, maximum, s.Stats().Active)
				for _, permit := range running[1:] {
					permit.Release()
				}
				next.p.Release()
				assert.Zero(t, s.Stats().Active)
			})
		})
	}
}

func TestSchedulerUserLimitAndCancelledHead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent = 3
		s := New(cfg)
		first := admitNow(t, s, 1, "large", 384<<20)
		own := submit(t.Context(), s, 1, "unknown", 64<<20)
		// A capped user must not strand the other slots. The supplied bound
		// for user 2 exceeds the remaining bytes by one and cannot be bypassed.
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		head := submit(ctx, s, 2, "unknown", (128<<20)+1)
		following := submit(t.Context(), s, 3, "unknown", -1)
		require.Equal(t, 3, s.Stats().Waiting)
		cancel()
		r := <-head
		require.ErrorIs(t, r.err, context.Canceled)
		assert.Nil(t, r.p)
		r = <-following
		require.NoError(t, r.err)
		assert.Equal(t, 1, s.Stats().Unknown)
		// The fallback reservation consumed all remaining 128 MiB.
		deadline, stop := context.WithTimeout(t.Context(), time.Second)
		defer stop()
		p, err := s.Acquire(deadline, 4, "large", 1)
		require.ErrorIs(t, err, context.DeadlineExceeded)
		assert.Nil(t, p)
		r.p.Release()
		assert.Equal(t, 1, s.Stats().Waiting)
		first.Release()
		r = <-own
		require.NoError(t, r.err)
		r.p.Release()
		assert.Equal(t, int64(2), s.Stats().Cancelled)
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerExclusiveOversizedRequests(t *testing.T) {
	for _, tc := range []struct {
		class  string
		budget int64
	}{{"medium", 256 << 20}, {"large", 512 << 20}} {
		t.Run(tc.class, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				cfg := schedulerConfig()
				cfg.MaxConcurrent, cfg.MaxWaiting = 3, 2
				s := New(cfg)
				a := admitNow(t, s, 1, tc.class, tc.budget-1)
				b := admitNow(t, s, 2, tc.class, 1)
				huge := submit(t.Context(), s, 3, tc.class, math.MaxInt64)
				small := submit(t.Context(), s, 4, tc.class, 1)
				_, err := s.Acquire(t.Context(), 5, tc.class, 1)
				require.ErrorIs(t, err, ErrFull)
				a.Release()
				synctest.Wait()
				require.Equal(t, 2, s.Stats().Waiting)
				b.Release()
				r := <-huge
				require.NoError(t, r.err)
				synctest.Wait()
				assert.Equal(t, 1, s.Stats().Active)
				assert.Equal(t, 1, s.Stats().Waiting)
				r.p.Release()
				r = <-small
				require.NoError(t, r.err)
				r.p.Release()
				assert.Zero(t, s.Stats().Active)
			})
		})
	}
}

func TestSchedulerReconfigurationAndSnapshots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		s := New(cfg)
		before := s.Config()
		cfg.WaitSeconds++
		require.Equal(t, schedulerConfig(), s.Config())
		active := admitNow(t, s, 1, "large", 100<<20)
		l := submit(t.Context(), s, 2, "large", 100<<20)
		m := submit(t.Context(), s, 2, "medium", 10<<20)
		s.Configure(schedulerConfig())
		require.Equal(t, 2, s.Stats().Waiting)
		s.Configure(cfg)
		require.Zero(t, s.Stats().Waiting)
		for _, pending := range []<-chan acquisition{l, m} {
			r := <-pending
			require.ErrorIs(t, r.err, ErrReconfigured)
			assert.Nil(t, r.p)
		}
		assert.Equal(t, schedulerConfig(), before)
		_, err := s.AcquireIfCurrent(t.Context(), 3, 0, "normal", 1, before)
		require.ErrorIs(t, err, ErrReconfigured)
		l = submit(t.Context(), s, 2, "unknown", -1)
		cfg.Mode = "observe"
		s.Configure(cfg)
		require.ErrorIs(t, (<-l).err, ErrReconfigured)
		observed := admitNow(t, s, 1, "unknown", -1)
		assert.Equal(t, 2, s.Stats().Active)
		observe := s.Config()
		cfg.Mode = "enforce"
		s.Configure(cfg)
		_, err = s.AcquireIfCurrent(t.Context(), 3, 0, "large", 100<<20, observe)
		require.ErrorIs(t, err, ErrReconfigured)
		l = submit(t.Context(), s, 2, "large", 100<<20)
		active.Release()
		synctest.Wait()
		assert.Equal(t, 1, s.Stats().Waiting, "observed request still occupies capacity")
		cfg.Mode = "off"
		s.Configure(cfg)
		require.ErrorIs(t, (<-l).err, ErrReconfigured)
		observed.Release()
		st := s.Stats()
		assert.Zero(t, st.Active)
		assert.Equal(t, int64(2), st.Admitted)
		admitNow(t, s, 4, "large", 100<<20).Release()
		assert.Equal(t, st, s.Stats())
	})
}

func TestSchedulerMemoryGuard(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MemoryGuard = 8, true
		s := New(cfg)
		assert.Equal(t, -1, s.Stats().AvailableMiB)
		assert.Equal(t, 1, s.Stats().EffectiveLimit)
		// Independent headrooms: a healthy host must not use its 1 GiB
		// threshold against the gateway's much smaller cgroup.
		for _, tc := range []struct{ used, large int }{{300, 3}, {512, 2}, {513, 2}, {640, 2}} {
			s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 1536 - tc.used})
			st := s.Stats()
			assert.Equal(t, 4096, st.HostAvailableMiB)
			assert.Equal(t, 1536-tc.used, st.ContainerAvailableMiB)
			assert.Equal(t, tc.large, st.EffectiveLimit)
		}
		a := admitNow(t, s, 1, "large", 72<<20)
		b := admitNow(t, s, 2, "large", 72<<20)
		s.SetMemory(common.QueueMemory{HostMiB: 900, LimitMiB: 1536, ContainerMiB: 1300})
		assert.Equal(t, 2, s.Stats().Active, "downshift must not terminate streams")
		assert.Zero(t, s.Stats().EffectiveLimit)
		c := submitWithLimit(t.Context(), s, 3, 32, "unknown", -1)
		d := submitWithLimit(t.Context(), s, 4, 32, "large", 114<<20)
		a.Release()
		b.Release()
		admitNow(t, s, 5, "medium", 12<<20).Release()
		admitNow(t, s, 5, "normal", 50).Release()
		// A failed read and a transient good sample must not open a paused lane.
		s.SetMemory(common.QueueMemory{HostMiB: -1})
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		synctest.Wait()
		assert.Equal(t, 2, s.Stats().Waiting)
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		r := <-c
		require.NoError(t, r.err)
		require.Equal(t, 1, s.Stats().Waiting)
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		synctest.Wait()
		assert.Equal(t, 1, s.Stats().Waiting, "the shared byte budget is still recovering")
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		r2 := <-d
		require.NoError(t, r2.err)
		r.p.Release()
		r2.p.Release()
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerCombinedReservationsAndNormalProgress(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MemoryGuard = 8, true
		s := New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 1236})
		// The declared bodies fit the old 512 MiB lane and three slots,
		// but not the shared budget for a 1.5 GiB gateway at this load.
		a := admitNow(t, s, 1, "large", 75303158)
		b := admitNow(t, s, 2, "large", 119603708)
		c := submitWithLimit(t.Context(), s, 3, 32, "large", 75307352)
		medium := submit(t.Context(), s, 4, "medium", 63<<20)
		require.Equal(t, 2, s.Stats().Waiting)
		admitNow(t, s, 5, "normal", 1<<20).Release()
		b.Release()
		for _, pending := range []<-chan acquisition{c, medium} {
			r := <-pending
			require.NoError(t, r.err)
			assert.Positive(t, r.p.Wait)
			r.p.Release()
		}
		a.Release()
		// A larger gateway can take the same mix, but remains subject to
		// the independent host budget.
		s = New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 3072, ContainerMiB: 2450})
		a = admitNow(t, s, 1, "large", 75303158)
		b = admitNow(t, s, 2, "large", 119603708)
		third := admitNow(t, s, 3, "large", 75307352)
		assert.Equal(t, 3, s.Stats().Large)
		third.Release()
		b.Release()
		a.Release()
	})
}

func TestSchedulerNormalReservationAndHardPressure(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MemoryGuard, cfg.MaxWaiting = 3, true, 2
		s := New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		big := admitNow(t, s, 1, "unknown", -1)
		mid := admitNow(t, s, 2, "medium", 32<<20)
		other := submitWithLimit(t.Context(), s, 3, 32, "medium", 16<<20)
		require.Equal(t, 1, s.Stats().Waiting)
		_, err := s.Acquire(t.Context(), 4, "large", 64<<20)
		require.ErrorIs(t, err, ErrFull)
		ordinary := admitNow(t, s, 4, "normal", 1024)
		next := submit(t.Context(), s, 5, "normal", 1000)
		assert.Equal(t, 2, s.Stats().Waiting)
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 50})
		assert.Zero(t, s.Stats().EffectiveTotal)
		big.Release()
		mid.Release()
		ordinary.Release()
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: -1})
		synctest.Wait()
		require.Equal(t, 2, s.Stats().Waiting)
		// Recover ordinary requests first. Capacity never exceeds the
		// administrator's maximum and cannot be raised by a personal override.
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 150})
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 150})
		r := <-next
		require.NoError(t, r.err)
		assert.Equal(t, 1, s.Stats().Active)
		assert.Equal(t, 1, s.Stats().Waiting)
		r.p.Release()
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		r = <-other
		require.NoError(t, r.err)
		r.p.Release()
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerDecodedSizeReturnsOnlyExcessReservation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MemoryGuard = 2, true
		s := New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096, LimitMiB: 1536, ContainerMiB: 900})
		first := admitNow(t, s, 1, "unknown", 128<<20)
		own := submit(t.Context(), s, 1, "normal", 1)
		large := submit(t.Context(), s, 2, "large", 100<<20)
		require.Equal(t, 2, s.Stats().Waiting)
		first.ConfirmDecodedSize(1024, cfg)
		r := <-large
		require.NoError(t, r.err)
		st := s.Stats()
		assert.Equal(t, 2, st.Active)
		assert.Equal(t, 1, st.Normal)
		assert.Equal(t, 1, st.Large)
		assert.Zero(t, st.Unknown)
		assert.EqualValues(t, 2, st.Admitted, "resizing is not a new admission")
		r.p.Release()
		synctest.Wait()
		assert.Empty(t, own, "the original user's slot stays held through streaming")
		first.Release()
		first.ConfirmDecodedSize(0, cfg)
		r = <-own
		require.NoError(t, r.err)
		r.p.Release()
		assert.Zero(t, s.Stats().Active)
		assert.Zero(t, s.Stats().Normal)
	})
}

func TestSchedulerDecodedSizeRespectsMediumBudget(t *testing.T) {
	cfg := schedulerConfig()
	cfg.MaxConcurrent, cfg.MemoryGuard, cfg.LargeMiB = 5, true, 256
	s := New(cfg)
	s.SetMemory(common.QueueMemory{HostMiB: 8192})
	active := admitNow(t, s, 1, "medium", 240<<20)
	large := admitNow(t, s, 2, "unknown", 128<<20)
	large.ConfirmDecodedSize(32<<20, cfg)
	assert.Equal(t, 1, s.Stats().Medium, "do not overflow the medium lane")
	assert.Equal(t, 1, s.Stats().Unknown)
	active.Release()
	other := admitNow(t, s, 3, "unknown", 128<<20)
	other.ConfirmDecodedSize(32<<20, cfg)
	assert.Equal(t, 1, s.Stats().Medium)
	assert.Equal(t, 1, s.Stats().Unknown)
	other.Release()
	large.Release()
	assert.Zero(t, s.Stats().Active)
}

func TestSchedulerStaleAndMissingSamples(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MemoryGuard = 8, true
		s := New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		assert.Equal(t, 4, s.Stats().EffectiveLimit)
		<-time.After(4 * time.Second)
		assert.Equal(t, -1, s.Stats().HostAvailableMiB)
		assert.Equal(t, 1, s.Stats().EffectiveLimit)
		s.SetMemory(common.QueueMemory{HostMiB: -1, LimitMiB: 1536, ContainerMiB: 0})
		assert.Zero(t, s.Stats().EffectiveTotal)
		s.SetMemory(common.QueueMemory{HostMiB: 0, LimitMiB: -1})
		assert.Zero(t, s.Stats().EffectiveTotal)
		cfg.Mode = "observe"
		s.Configure(cfg)
		observed := admitNow(t, s, 1, "large", 100<<20)
		cfg.Mode = "enforce"
		cfg.MemoryGuard = false
		s.Configure(cfg)
		admitNow(t, s, 2, "large", 100<<20).Release()
		observed.Release()
		assert.Equal(t, 8, s.Stats().EffectiveTotal)
	})
}

func TestSchedulerConcurrentBacklogAndStaticDownshift(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.MaxConcurrent, cfg.MaxWaiting, cfg.MemoryGuard = 4, 5, true
		s := New(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 900})
		start := make(chan struct{})
		results := make(chan acquisition, 5)
		for id := range 5 {
			go func() {
				<-start
				p, err := s.Acquire(t.Context(), id+1, "large", 100<<20)
				results <- acquisition{p, err}
			}()
		}
		close(start)
		synctest.Wait()
		require.Len(t, results, 1)
		require.ErrorIs(t, (<-results).err, ErrFull)
		require.Equal(t, 4, s.Stats().Waiting)

		// Let the backlog recover one slot at a time, retaining an ordinary slot.
		for _, admitted := range []int{0, 1, 2, 3} {
			s.SetMemory(common.QueueMemory{HostMiB: 4096})
			synctest.Wait()
			require.Len(t, results, admitted)
		}
		var running [3]*Permit
		for i := range running {
			r := <-results
			require.NoError(t, r.err)
			assert.Positive(t, r.p.Wait, "a queued request must trigger revalidation even within one clock tick")
			running[i] = r.p
		}
		cfg.MaxConcurrent = 1
		s.Configure(cfg)
		require.ErrorIs(t, (<-results).err, ErrReconfigured)
		require.Equal(t, 3, s.Stats().Active)
		pending := submit(t.Context(), s, 6, "unknown", -1)
		running[0].Release()
		running[1].Release()
		synctest.Wait()
		assert.Equal(t, 1, s.Stats().Waiting)
		running[2].Release()
		r := <-pending
		require.NoError(t, r.err)
		r.p.Release()
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerTimeoutAtRelease(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		cfg := schedulerConfig()
		cfg.WaitSeconds = 1
		s := New(cfg)
		holder := admitNow(t, s, 1, "large", 100<<20)
		time.AfterFunc(time.Second, holder.Release)
		first := submit(t.Context(), s, 2, "unknown", -1)
		<-time.After(500 * time.Millisecond)
		second := submit(t.Context(), s, 2, "large", 100<<20)
		r := <-first
		require.ErrorIs(t, r.err, ErrTimeout)
		assert.Nil(t, r.p)
		r = <-second
		require.NoError(t, r.err)
		assert.Equal(t, 500*time.Millisecond, r.p.Wait)
		r.p.Release()
		assert.Equal(t, int64(1), s.Stats().TimedOut)
		assert.Zero(t, s.Stats().Waiting)
		assert.Zero(t, s.Stats().Active)
	})
}

func TestSchedulerCancellationRacesConcurrentRelease(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(schedulerConfig())
		holder := admitNow(t, s, 1, "large", 100<<20)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		first := submit(ctx, s, 2, "unknown", -1)
		second := submit(t.Context(), s, 3, "large", 100<<20)
		start := make(chan struct{})
		var wg sync.WaitGroup
		for _, action := range []func(){cancel, holder.Release, holder.Release} {
			wg.Go(func() {
				<-start
				action()
			})
		}
		close(start)
		wg.Wait()
		r := <-first
		if r.err == nil {
			require.NotNil(t, r.p)
			assert.Equal(t, 1, s.Stats().Waiting)
			r.p.Release()
		} else {
			require.ErrorIs(t, r.err, context.Canceled)
			assert.Nil(t, r.p)
		}
		r = <-second
		require.NoError(t, r.err)
		st := s.Stats()
		assert.Equal(t, int64(3), st.Admitted+st.Cancelled)
		assert.Equal(t, 1, st.Active)
		assert.Equal(t, 3, st.TopUserID)
		assert.Zero(t, st.Waiting)
		r.p.Release()
		assert.Zero(t, s.Stats().Active)
	})
}

func TestAdmissionConfigAndBoundaries(t *testing.T) {
	cfg := DefaultConfig()
	require.Equal(t, "off", cfg.Mode)
	for _, tc := range []struct {
		size    int64
		encoded bool
		class   string
	}{
		{-1, false, "unknown"}, {0, false, "normal"}, {30, true, "unknown"},
		{(8 << 20) - 1, false, "normal"}, {8 << 20, false, "medium"},
		{(64 << 20) - 1, false, "medium"}, {64 << 20, false, "large"},
	} {
		assert.Equal(t, tc.class, cfg.Classify(tc.size, tc.encoded))
	}
	cfg.Mode = "observe"
	encoded, err := common.Marshal(cfg)
	require.NoError(t, err)
	parsed, err := ParseConfig(string(encoded))
	require.NoError(t, err)
	require.Equal(t, cfg, parsed)
	var legacy map[string]any
	require.NoError(t, common.Unmarshal(encoded, &legacy))
	legacy["groups"], legacy["channel_ids"] = []string{"dedicated"}, []int{4}
	oldJSON, err := common.Marshal(legacy)
	require.NoError(t, err)
	upgraded, err := ParseConfig(string(oldJSON))
	require.NoError(t, err)
	require.Equal(t, cfg, upgraded)
	for _, limit := range []int{33, 512, 1024} {
		wide := cfg
		wide.MaxConcurrent, wide.PerUser = limit, 32
		b, err := common.Marshal(wide)
		require.NoError(t, err)
		got, err := ParseConfig(string(b))
		require.NoError(t, err, "max_concurrent=%d", limit)
		assert.Equal(t, wide, got)
	}
	for key, invalid := range map[string][]any{
		"mode": {"invalid"}, "groups": {[]string{"dedicated"}}, "channel_ids": {[]int{4}}, "per_user": {0, 3}, "max_concurrent": {0, 1025, 32.5},
		"large_mib": {8, 1025}, "medium_mib": {0}, "wait_seconds": {0, 121}, "max_waiting": {201},
		"memory_guard": {nil, "true"}, "unknown_key": {true},
	} {
		for _, v := range invalid {
			var m map[string]any
			require.NoError(t, common.Unmarshal(encoded, &m))
			m[key] = v
			b, err := common.Marshal(m)
			require.NoError(t, err)
			_, err = ParseConfig(string(b))
			assert.Error(t, err, "%s=%v", key, v)
		}
	}
	cfg.MaxConcurrent, cfg.PerUser = 1024, 33
	encoded, err = common.Marshal(cfg)
	require.NoError(t, err)
	_, err = ParseConfig(string(encoded))
	assert.Error(t, err, "a higher global maximum must not widen the default per-user limit")
}
