package perfmetrics

import (
	"maps"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/setting/gutsconsole"
)

const (
	monitorMinutes = 60
	// Each active (group, model) uses about 4 KiB for 60 closed minutes
	// and one in progress. Bound both the pair count and retained strings.
	maxMonitorPairs = 4096
)

type monitorKey struct{ group, model string }

type monitorMinute struct {
	minute int64
	counts counters
}

type monitorTimeline struct {
	last   int64
	points [monitorMinutes + 1]monitorMinute
	closed *monitorWindow
}

// Cache only immutable per-pair counters for this closed window (~1 KiB).
// Permissions and the combined group metrics are reapplied on every read.
type monitorWindow struct {
	first int64
	total counters
	rates [monitorMinutes]struct{ requests, successes int64 }
}

// This store is process-local. It never reads the hourly buckets or participates
// in their drain/restore cycle. No identity, channel or error is retained.
type monitorRing struct {
	mu       sync.Mutex
	capacity int
	latest   int64
	multiple bool
	series   map[monitorKey]*monitorTimeline
}

var groupMonitor = monitorRing{capacity: maxMonitorPairs}

// ResetGroupMonitor also handles a disable/re-enable with no traffic in between.
func ResetGroupMonitor() {
	groupMonitor.mu.Lock()
	groupMonitor.clear()
	groupMonitor.mu.Unlock()
}

func (ring *monitorRing) clear() {
	ring.series = nil
	ring.latest = 0
}

// expire runs at most once per elapsed minute on either a read or write.
// Absolute minute stamps prevent stale cells from reappearing after wraparound.
func (ring *monitorRing) expire(minute int64) {
	if minute <= ring.latest {
		return
	}
	ring.latest = minute
	for key, line := range ring.series {
		if line.last < minute-monitorMinutes {
			delete(ring.series, key)
		} else {
			line.closed = nil
		}
	}
}

func (ring *monitorRing) record(ts int64, group, model string, delta counters) {
	// "auto" is not a destination. Resolved retries already carry UsingGroup.
	// Match the maximum UTF-8 size of the group and model in an ability.
	if group == "" || group == "auto" || model == "" || len(group) > 64*4 || len(model) > 255*4 {
		return
	}
	minute := ts / 60
	ring.mu.Lock()
	defer ring.mu.Unlock()

	if ring.multiple || minute < 0 || minute < ring.latest-monitorMinutes {
		return
	}
	ring.expire(minute)
	key := monitorKey{group, model}
	line := ring.series[key]
	if line == nil {
		if len(ring.series) >= ring.capacity {
			return
		}
		if ring.series == nil {
			ring.series = make(map[monitorKey]*monitorTimeline)
		}
		line = &monitorTimeline{}
		// A model can be a substring of a much larger request.
		ring.series[monitorKey{strings.Clone(group), strings.Clone(model)}] = line
	}
	line.last = max(line.last, minute)
	point := &line.points[minute%int64(len(line.points))]
	if point.minute != minute {
		*point = monitorMinute{minute: minute}
	}
	point.counts.merge(delta)
	if line.closed != nil && minute < line.closed.first+monitorMinutes {
		// A request may have crossed a minute boundary while being recorded.
		line.closed = nil
	}
}

// Hold the writer lock for at most one 61-cell line, never a catalog query,
// serialization, or aggregation across multiple routes.
func (ring *monitorRing) window(key monitorKey, first int64) *monitorWindow {
	ring.mu.Lock()
	defer ring.mu.Unlock()
	line := ring.series[key]
	if line == nil {
		return nil
	}
	if line.closed != nil && line.closed.first == first {
		return line.closed
	}
	window := &monitorWindow{first: first}
	for i := range line.points {
		point := &line.points[i]
		index := point.minute - first
		if index < 0 || index >= monitorMinutes {
			continue
		}
		window.rates[index].requests = point.counts.requestCount
		window.rates[index].successes = point.counts.successCount
		window.total.merge(point.counts)
	}
	line.closed = window
	return window
}

type MonitorPoint struct {
	State       string   `json:"state"`
	SuccessRate *float64 `json:"success_rate"`
	SampleCount *int64   `json:"sample_count,omitempty"`
}

type MonitorSummary struct {
	MonitorPoint
	AvgTtftMs    *int64   `json:"avg_ttft_ms"`
	AvgLatencyMs *int64   `json:"avg_latency_ms"`
	AvgTps       *float64 `json:"avg_tps"`
}

type MonitorModel struct {
	Model string `json:"model"`
	MonitorSummary
}

type MonitorGroup struct {
	Group string `json:"group"`
	MonitorSummary
	Series [monitorMinutes]MonitorPoint `json:"series"`
	Models []MonitorModel               `json:"models"`
}

type GroupMonitorResult struct {
	Enabled     bool           `json:"enabled"`
	Collecting  bool           `json:"collecting"`
	WindowStart int64          `json:"window_start"`
	WindowEnd   int64          `json:"window_end"`
	UpdatedAt   int64          `json:"updated_at"`
	Groups      []MonitorGroup `json:"groups"`
}

func monitorPoint(value counters, admin bool) MonitorPoint {
	var point MonitorPoint
	if admin {
		point.SampleCount = new(value.requestCount)
	}
	switch {
	case value.requestCount == 0:
		point.State = "empty"
	case value.requestCount < 5:
		point.State = "insufficient"
	default:
		rate := successRate(value)
		point.SuccessRate = new(math.Round(rate*100) / 100)
		switch {
		case rate >= 90:
			point.State = "good"
		case rate >= 70:
			point.State = "warn"
		default:
			point.State = "bad"
		}
	}
	return point
}

func monitorSummary(value counters, admin bool) MonitorSummary {
	summary := MonitorSummary{MonitorPoint: monitorPoint(value, admin)}
	if summary.SuccessRate == nil {
		return summary
	}
	summary.AvgLatencyMs = new(avg(value.totalLatencyMs, value.requestCount))
	if value.ttftCount > 0 {
		summary.AvgTtftMs = new(avg(value.ttftSumMs, value.ttftCount))
	}
	if value.outputTokens > 0 && value.generationMs > 0 {
		summary.AvgTps = new(avgTps(value))
	}
	return summary
}

// GroupMonitorCollecting lets the dashboard skip all catalog queries if
// either switch is off. QueryGroupMonitor rechecks before serving a view.
func GroupMonitorCollecting() bool {
	return gutsconsole.MonitorEnabled() && metricsSetting().Enabled
}

// QueryGroupMonitor accepts only the caller's currently enabled, visible models.
// Nil and empty scopes both mean no access. The operator can narrow, never
// expand, this set. The caller must establish single-instance coverage first.
func QueryGroupMonitor(visible map[string][]string, admin, singleInstance bool) GroupMonitorResult {
	cfg := gutsconsole.ReadMonitor()
	collecting := cfg.Enabled && metricsSetting().Enabled && singleInstance
	groupMonitor.mu.Lock()
	groupMonitor.multiple = !singleInstance
	if !collecting {
		groupMonitor.clear()
	}
	groupMonitor.mu.Unlock()
	return groupMonitor.query(time.Now().Unix(), cfg, collecting, visible, admin)
}

func (ring *monitorRing) query(ts int64, cfg gutsconsole.MonitorConfig, collecting bool, visible map[string][]string, admin bool) GroupMonitorResult {
	end := ts - ts%60
	result := GroupMonitorResult{
		Enabled: cfg.Enabled, Collecting: collecting, UpdatedAt: ts,
		WindowStart: end - monitorMinutes*60, WindowEnd: end,
		Groups: []MonitorGroup{},
	}
	if !collecting || !cfg.Enabled {
		return result
	}
	ring.mu.Lock()
	ring.expire(end / 60)
	ring.mu.Unlock()

	order := cfg.Groups
	if len(order) == 0 {
		order = slices.Sorted(maps.Keys(visible))
	}
	first := result.WindowStart / 60
	for _, name := range order {
		models := visible[name]
		if name == "" || name == "auto" || len(models) == 0 {
			continue
		}
		group := MonitorGroup{Group: name, Models: make([]MonitorModel, 0, len(models))}
		var total counters
		var minutes [monitorMinutes]counters
		for _, model := range models {
			var modelTotal counters
			if window := ring.window(monitorKey{name, model}, first); window != nil {
				modelTotal = window.total
				for i, rate := range window.rates {
					minutes[i].requestCount += rate.requests
					minutes[i].successCount += rate.successes
				}
			}
			total.merge(modelTotal)
			group.Models = append(group.Models, MonitorModel{Model: model, MonitorSummary: monitorSummary(modelTotal, admin)})
		}
		group.MonitorSummary = monitorSummary(total, admin)
		for i := range minutes {
			group.Series[i] = monitorPoint(minutes[i], admin)
		}
		result.Groups = append(result.Groups, group)
	}
	return result
}
