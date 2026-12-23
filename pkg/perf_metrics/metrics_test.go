package perfmetrics

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/gutsconsole"
	"github.com/samber/lo"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestClassifyRelayOutcome(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, tc := range []struct {
		name string
		ctx  context.Context
		err  *types.NewAPIError
		want Outcome
	}{
		{"success", context.Background(), nil, OutcomeSuccess},
		{"upstream bad request", context.Background(), types.InitOpenAIError("unknown", 400), OutcomeIgnored},
		{"upstream credentials returned as 400", context.Background(), types.InitOpenAIError("invalid_api_key", 400), OutcomeFailure},
		{"wrapped credentials keep their cause", context.Background(), types.NewErrorWithStatusCode(types.InitOpenAIError("invalid_api_key", 400), types.ErrorCodeInvalidRequest, 400), OutcomeFailure},
		{"upstream context limit returned as 500", context.Background(), types.InitOpenAIError("context_length_exceeded", 500), OutcomeIgnored},
		{"local rate limit", context.Background(), types.NewErrorWithStatusCode(errors.New("limited"), types.ErrorCodeInvalidRequest, 429), OutcomeIgnored},
		{"upstream rate limit", context.Background(), types.InitOpenAIError("rate_limit_exceeded", 429), OutcomeFailure},
		{"local quota", context.Background(), types.NewError(errors.New("quota"), types.ErrorCodeInsufficientUserQuota), OutcomeIgnored},
		{"local violation fee", context.Background(), types.NewError(errors.New("csam"), types.ErrorCodeViolationFeeGrokCSAM), OutcomeIgnored},
		{"local client count token failure", context.Background(), types.NewError(errors.New("bad base64"), types.ErrorCodeCountTokenFailed, types.ErrOptionWithStatusCode(400)), OutcomeIgnored},
		{"local internal count token failure", context.Background(), types.NewError(errors.New("internal"), types.ErrorCodeCountTokenFailed), OutcomeFailure},
		{"upstream quota", context.Background(), types.InitOpenAIError("insufficient_quota", 429), OutcomeFailure},
		{"upstream gateway quota", context.Background(), types.InitOpenAIError(types.ErrorCodeInsufficientUserQuota, 403), OutcomeFailure},
		{"unavailable channel", context.Background(), types.NewErrorWithStatusCode(errors.New("disabled"), types.ErrorCodeGetChannelFailed, 403), OutcomeFailure},
		{"empty upstream response", context.Background(), types.NewError(errors.New("empty"), types.ErrorCodeEmptyResponse), OutcomeFailure},
		{"network failure", context.Background(), types.NewOpenAIError(errors.New("connection refused"), types.ErrorCodeDoRequestFailed, 500), OutcomeFailure},
		{"connection closed after non-stream response", canceled, nil, OutcomeSuccess},
		{"client cancellation", canceled, types.NewOpenAIError(errors.New("context canceled"), types.ErrorCodeDoRequestFailed, 500), OutcomeIgnored},
		{"upstream deadline", context.Background(), types.NewOpenAIError(context.DeadlineExceeded, types.ErrorCodeDoRequestFailed, 504), OutcomeFailure},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, ClassifyRelayOutcome(tc.ctx, &relaycommon.RelayInfo{}, tc.err))
		})
	}
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{PerformanceBusinessRejection: true}, nil))
}

func TestStreamOutcomeClassification(t *testing.T) {
	for _, tc := range []struct {
		name string
		mark func(*relaycommon.StreamStatus)
		end  relaycommon.StreamEndReason
		want Outcome
	}{
		{"completed", (*relaycommon.StreamStatus).MarkCompleted, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"business rejection", func(s *relaycommon.StreamStatus) { s.MarkFailed("context_length_exceeded", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"service error", func(s *relaycommon.StreamStatus) { s.MarkFailed("server_error", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"error after completion", func(s *relaycommon.StreamStatus) { s.MarkCompleted(); s.MarkFailed("", "server_error", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"output limit", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("max_output_tokens") }, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"content filter", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("content_filter") }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client cancel", (*relaycommon.StreamStatus).MarkCancelled, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client gone", nil, relaycommon.StreamEndReasonClientGone, OutcomeIgnored},
		{"timeout", nil, relaycommon.StreamEndReasonTimeout, OutcomeFailure},
		{"missing terminal", nil, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"done marker without terminal", nil, relaycommon.StreamEndReasonDone, OutcomeSuccess},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stream := relaycommon.NewStreamStatus()
			stream.RequireTerminal()
			if tc.mark != nil {
				tc.mark(stream)
			}
			stream.SetEndReason(tc.end, nil)
			assert.Equal(t, tc.want, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: stream}, nil))
		})
	}
}

func TestClientCancellationDuringUpstreamRead(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	stream := relaycommon.NewStreamStatus()
	stream.RequireTerminal()
	stream.SetEndReason(relaycommon.StreamEndReasonScannerErr, errors.New("reader closed"))
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(ctx, &relaycommon.RelayInfo{StreamStatus: stream}, nil))

	deadline := relaycommon.NewStreamStatus()
	deadline.SetEndReason(relaycommon.StreamEndReasonClientGone, context.DeadlineExceeded)
	assert.Equal(t, OutcomeFailure, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: deadline}, nil))
}

func TestPerformanceWindowIncludesCurrentHour(t *testing.T) {
	now := time.Date(2026, 9, 14, 12, 37, 0, 0, time.UTC)
	start, end := queryWindow(now, 24)
	assert.Equal(t, time.Date(2026, 9, 13, 13, 0, 0, 0, time.UTC).Unix(), start)
	assert.Equal(t, now.Unix(), end)
}

func TestHourlySuccessSeriesWeightsSmallerBuckets(t *testing.T) {
	points := recentSuccessSeries(map[int64]counters{
		3600: {requestCount: 100, successCount: 100},
		3900: {requestCount: 1},
		7200: {requestCount: 1, successCount: 1},
	})
	assert.Equal(t, []SuccessRatePoint{{Ts: 3600, SuccessRate: 99.01}, {Ts: 7200, SuccessRate: 100}}, points)
}

func TestRecentHistoryRejectsOversizedModelLists(t *testing.T) {
	_, err := QuerySummaryAll(24, nil, make([]string, 51)...)
	require.EqualError(t, err, "Invalid parameters")
}

// Terminal task sampling: success/failure counts, end-to-end latency, and
// token throughput only for successful tasks that report tokens.
func TestRecordTaskResultSamplesTerminalTasks(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	now := time.Now().Unix()
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusSuccess,
		Group:      "a",
		SubmitTime: now - 120,
		StartTime:  now - 100,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, &relaycommon.TaskInfo{TotalTokens: 5000})
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusFailure,
		Group:      "a",
		SubmitTime: now - 60,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, relaycommon.FailTaskInfo("boom"))
	RecordTaskResult(&model.Task{Status: model.TaskStatusSuccess, FinishTime: now}, nil)

	assert.Equal(t, map[bucketKey]counters{
		{model: "video-model", group: "a"}: {
			requestCount:   2,
			successCount:   1,
			totalLatencyMs: 180000,
			outputTokens:   5000,
			generationMs:   100000,
		},
	}, mergedHotBuckets())
}

// Immediate submit results: only successes are sampled, timed from relay start.
func TestRecordImmediateTaskResultSamplesSuccessOnly(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	info := &relaycommon.RelayInfo{OriginModelName: "image-model", UsingGroup: "a", StartTime: time.Now().Add(-2 * time.Second)}
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusSuccess, TotalTokens: 4096})
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("boom"))
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusInProgress})
	RecordImmediateTaskResult(info, nil)

	merged := mergedHotBuckets()
	require.Len(t, merged, 1)
	got := merged[bucketKey{model: "image-model", group: "a"}]
	assert.GreaterOrEqual(t, got.totalLatencyMs, int64(2000))
	assert.Equal(t, counters{
		requestCount:   1,
		successCount:   1,
		totalLatencyMs: got.totalLatencyMs,
		outputTokens:   4096,
		generationMs:   got.totalLatencyMs,
	}, got)
}

func mergedHotBuckets() map[bucketKey]counters {
	merged := map[bucketKey]counters{}
	hotBuckets.Range(func(key, value any) bool {
		k := key.(bucketKey)
		k.bucketTs = 0
		mergeCounters(merged, k, value.(*atomicBucket).snapshot())
		return true
	})
	return merged
}

// TEST_PERF_MYSQL_DSN / TEST_PERF_POSTGRES_DSN optionally run the aggregation
// against isolated real MySQL/PostgreSQL databases.
func TestPerformanceAggregationAndFlush(t *testing.T) {
	for _, dialect := range []struct{ name, env string }{
		{"sqlite", ""}, {"mysql", "TEST_PERF_MYSQL_DSN"}, {"postgres", "TEST_PERF_POSTGRES_DSN"},
	} {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := ""
			if dialect.env != "" {
				dsn = os.Getenv(dialect.env)
				if dsn == "" {
					t.Skip("isolated test database DSN is not configured")
				}
			}
			t.Setenv("SQL_DSN", dsn)
			oldDB, oldPath, oldMaster, oldRedis := model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled
			oldType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
			common.SQLitePath, common.IsMasterNode, common.RedisEnabled = filepath.Join(t.TempDir(), "perf.db"), false, false
			hotBuckets.Clear()
			t.Cleanup(func() {
				model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled = oldDB, oldPath, oldMaster, oldRedis
				common.SetDatabaseTypes(oldType, oldLogType)
				hotBuckets.Clear()
			})
			require.NoError(t, model.InitDB())
			db := model.DB
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
			require.NoError(t, db.Migrator().DropTable(&model.PerfMetric{}))
			require.NoError(t, db.AutoMigrate(&model.PerfMetric{}))
			versionQuery := "SELECT version()"
			if dialect.name == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)

			now := time.Now()
			start, _ := queryWindow(now, 24)
			hour := now.Unix() - now.Unix()%3600 - 3600
			// Historical counters remain usable without reclassification or migration.
			for _, row := range []model.PerfMetric{
				{ModelName: "test-model", Group: "a", BucketTs: hour, RequestCount: 100, SuccessCount: 100, TotalLatencyMs: 100000, TtftCount: 100, TtftSumMs: 10000, OutputTokens: 200, GenerationMs: 40000},
				{ModelName: "test-model", Group: "inactive", BucketTs: hour, RequestCount: 100},
				{ModelName: "test-model", Group: "a", BucketTs: start - 3600, RequestCount: 100},
			} {
				require.NoError(t, model.UpsertPerfMetric(&row))
			}
			groups := []string{"a", "b"}

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "b", StartTime: now}, types.InitOpenAIError("unknown", 400))
			businessRejected, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			require.NotNil(t, businessRejected.Summary)
			assert.Equal(t, 100.0, businessRejected.Summary.SuccessRate)

			failure := &atomicBucket{}
			failure.add(Sample{LatencyMs: 2000})
			hotBuckets.Store(bucketKey{model: "test-model", group: "b", bucketTs: hour}, failure)
			before, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			require.NotNil(t, before.Summary)
			assert.Equal(t, Summary{SuccessRate: 99.01, AvgLatencyMs: 1009, AvgTps: 5}, *before.Summary)
			assert.Equal(t, start, before.WindowStart)
			require.Len(t, before.Series, 1)
			assert.Equal(t, hour, before.Series[0].Ts)
			assert.InDelta(t, 99.01, before.Series[0].SuccessRate, 0.01)
			require.Len(t, before.Groups, 2)

			summary, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, before.Summary, summary.Summary)
			require.Len(t, summary.Models, 1)
			assert.Equal(t, 99.01, summary.Models[0].SuccessRate)
			assert.Equal(t, 99.01, summary.Models[0].RecentSuccessSeries[0].SuccessRate)
			encoded, err := common.Marshal(summary)
			require.NoError(t, err)
			assert.NotContains(t, string(encoded), "request_count")
			assert.NotContains(t, string(encoded), "success_count")

			flushCompletedBuckets()
			flushCompletedBuckets()
			after, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			assert.Equal(t, before.Series, after.Series)

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "a", StartTime: now}, types.InitOpenAIError("context_length_exceeded", 400))
			after, err = Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			onlyA, err := Query(QueryParams{Model: "test-model", Group: "a", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, 100.0, onlyA.Summary.SuccessRate)
			empty, err := Query(QueryParams{Model: "missing", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Nil(t, empty.Summary)
			assert.Empty(t, empty.Series)

			require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{ModelName: "second-model", Group: "a", BucketTs: hour, RequestCount: 1}))
			combined, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, 98.04, combined.Summary.SuccessRate)
			assert.Equal(t, 99.01, combined.Models[0].SuccessRate)

			t.Run("recent models are summarized over their status sample hours", func(t *testing.T) {
				for i := range 26 {
					require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{
						ModelName: "history-model", Group: "a", BucketTs: hour - int64(i+1)*6*3600,
						RequestCount: 1, SuccessCount: 1,
					}))
				}
				for _, row := range []model.PerfMetric{
					{ModelName: "history-model", Group: "a", BucketTs: hour + 60, RequestCount: 100, SuccessCount: 100},
					{ModelName: "history-model", Group: "inactive", BucketTs: hour + 120, RequestCount: 100},
					{ModelName: "history-model", Group: "a", BucketTs: hour + 2*3600, RequestCount: 1},
					{ModelName: "history-idle", Group: "a", BucketTs: hour - 3*24*3600, RequestCount: 1},
					{ModelName: "history-hidden", Group: "inactive", BucketTs: hour - 3*24*3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				require.NoError(t, db.Create(&model.PerfMetric{ModelName: "history-model", Group: "a", BucketTs: hour - 3600}).Error)
				hotFailure := &atomicBucket{}
				hotFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-model", group: "b", bucketTs: hour + 120}, hotFailure)
				hotSuccess := &atomicBucket{}
				hotSuccess.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot", group: "a", bucketTs: hour}, hotSuccess)
				hiddenFailure := &atomicBucket{}
				hiddenFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-hidden", group: "inactive", bucketTs: hour}, hiddenFailure)

				window, err := QuerySummaryAll(24, groups)
				require.NoError(t, err)
				history, err := QuerySummaryAll(24, groups, "history-model", "history-idle", "history-hidden", "history-hot", "missing")
				require.NoError(t, err)
				assert.Equal(t, window.WindowStart, history.WindowStart)
				summaries := lo.KeyBy(history.Models, func(m ModelSummary) string { return m.ModelName })
				assert.Equal(t, int64(124), summaries["history-model"].RequestCount)
				assert.Equal(t, 99.19, summaries["history-model"].SuccessRate)
				assert.Equal(t, int64(1), summaries["history-idle"].RequestCount)
				assert.Equal(t, 0.0, summaries["history-idle"].SuccessRate)
				assert.NotContains(t, summaries, "history-hidden")
				points := history.RecentSuccessSeries["history-model"]
				require.Len(t, points, 24)
				expected := make([]SuccessRatePoint, 0, 24)
				for i := 23; i > 0; i-- {
					expected = append(expected, SuccessRatePoint{Ts: hour - int64(i)*6*3600, SuccessRate: 100})
				}
				expected = append(expected, SuccessRatePoint{Ts: hour, SuccessRate: 99.01})
				assert.Equal(t, expected, points)
				assert.Equal(t, []SuccessRatePoint{{Ts: hour - 3*24*3600, SuccessRate: 0}}, history.RecentSuccessSeries["history-idle"])
				assert.Equal(t, []SuccessRatePoint{{Ts: hour, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot"])
				assert.Empty(t, history.RecentSuccessSeries["history-hidden"])
				assert.Empty(t, history.RecentSuccessSeries["missing"])

				denied, err := QuerySummaryAll(24, []string{}, "history-model", "history-hidden")
				require.NoError(t, err)
				assert.Empty(t, denied.RecentSuccessSeries)
				flushCompletedBuckets()
				persisted, err := QuerySummaryAll(24, groups, "history-model", "history-hot")
				require.NoError(t, err)
				assert.Equal(t, points, persisted.RecentSuccessSeries["history-model"])
				assert.Equal(t, history.RecentSuccessSeries["history-hot"], persisted.RecentSuccessSeries["history-hot"])
			})

			t.Run("recent history stops at the 7 day boundary even with fewer than 24 samples", func(t *testing.T) {
				historyStart, _ := queryWindow(now, 7*24)
				for _, row := range []model.PerfMetric{
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart, RequestCount: 1, SuccessCount: 1},
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
					{ModelName: "history-expired", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				hotExpired := &atomicBucket{}
				hotExpired.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-expired", group: "a", bucketTs: historyStart - 3600}, hotExpired)
				hotBoundary := &atomicBucket{}
				hotBoundary.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-boundary", group: "a", bucketTs: historyStart}, hotBoundary)

				history, err := QuerySummaryAll(24, groups, "history-boundary", "history-expired", "history-hot-expired", "history-hot-boundary")
				require.NoError(t, err)
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-boundary"])
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot-boundary"])
				assert.Empty(t, history.RecentSuccessSeries["history-expired"])
				assert.Empty(t, history.RecentSuccessSeries["history-hot-expired"])
			})
		})
	}
}

func TestGroupMonitorCompletedMinutes(t *testing.T) {
	end := time.Date(2026, 12, 23, 0, 37, 0, 0, time.UTC).Unix()
	start := end - 3600
	cfg := gutsconsole.MonitorConfig{Enabled: true, Groups: []string{"west", "private", "east"}}
	visible := map[string][]string{"east": {"fast", "slow", "sparse"}, "west": {"idle"}, "other": {"fast"}}
	ring := monitorRing{capacity: maxMonitorPairs}
	ring.record(start, "east", "fast", counters{
		requestCount: 20, successCount: 18, totalLatencyMs: 2000,
		ttftCount: 2, ttftSumMs: 200, outputTokens: 160, generationMs: 2000,
	})
	ring.record(start+75, "east", "hidden", counters{requestCount: 100})
	ring.record(start+120, "east", "sparse", counters{
		requestCount: 3, successCount: 2, totalLatencyMs: 600,
		ttftCount: 2, ttftSumMs: 100, outputTokens: 40, generationMs: 3000,
	})
	ring.record(end-1, "east", "slow", counters{requestCount: 5, totalLatencyMs: 3000})
	ring.record(end, "east", "fast", counters{requestCount: 10, successCount: 7})
	// Delayed writes from an expired minute cannot overwrite the current slot.
	ring.record(start-1, "east", "fast", counters{requestCount: 99})
	ring.record(start, "private", "fast", counters{requestCount: 10})

	result := ring.query(end+35, cfg, true, visible, true)
	assert.Equal(t, start, result.WindowStart)
	assert.Equal(t, end, result.WindowEnd)
	assert.Equal(t, end+35, result.UpdatedAt)
	require.Len(t, result.Groups, 2)
	assert.Equal(t, "west", result.Groups[0].Group)
	assert.Equal(t, "empty", result.Groups[0].State)
	assert.Equal(t, new(int64(0)), result.Groups[0].SampleCount)
	g := result.Groups[1]
	assert.Equal(t, "east", g.Group)
	assert.Equal(t, MonitorSummary{
		MonitorPoint: MonitorPoint{State: "warn", SampleCount: new(int64(28)), SuccessRate: new(71.43)},
		AvgTtftMs:    new(int64(75)), AvgLatencyMs: new(int64(200)), AvgTps: new(40.0),
	}, g.MonitorSummary)
	require.Len(t, g.Series, 60)
	assert.Equal(t, MonitorPoint{State: "good", SampleCount: new(int64(20)), SuccessRate: new(90.0)}, g.Series[0])
	assert.Equal(t, MonitorPoint{State: "empty", SampleCount: new(int64(0))}, g.Series[1])
	assert.Equal(t, MonitorPoint{State: "insufficient", SampleCount: new(int64(3))}, g.Series[2])
	assert.Equal(t, MonitorPoint{State: "bad", SampleCount: new(int64(5)), SuccessRate: new(0.0)}, g.Series[59])
	require.Len(t, g.Models, 3)
	assert.Equal(t, new(80.0), g.Models[0].AvgTps)
	assert.Equal(t, new(int64(600)), g.Models[1].AvgLatencyMs)
	assert.Nil(t, g.Models[1].AvgTps)
	assert.Nil(t, g.Models[1].AvgTtftMs)
	assert.Equal(t, MonitorSummary{MonitorPoint: g.Series[2]}, g.Models[2].MonitorSummary)

	member, err := common.Marshal(ring.query(end+35, cfg, true, visible, false))
	require.NoError(t, err)
	for _, forbidden := range []string{"sample_count", "request_count", "success_count", "output_tokens", "hidden", "private", "other"} {
		assert.NotContains(t, string(member), forbidden)
	}
	assert.Contains(t, string(member), `"success_rate":null`)
	assert.Contains(t, string(member), `"avg_ttft_ms":null`)
	assert.Contains(t, string(member), `"avg_tps":null`)
	assert.Contains(t, string(member), `"avg_latency_ms":null`)

	next := ring.query(end+60, cfg, true, visible, true).Groups[1]
	assert.Equal(t, MonitorPoint{State: "warn", SampleCount: new(int64(10)), SuccessRate: new(70.0)}, next.Series[59])
	assert.Equal(t, new(int64(18)), next.SampleCount)
	assert.Equal(t, "empty", ring.query(end+61*60, cfg, true, visible, true).Groups[1].State)
	restarted := monitorRing{capacity: maxMonitorPairs}
	assert.Equal(t, "empty", restarted.query(end+35, cfg, true, visible, true).Groups[1].State)
	assert.Empty(t, restarted.query(end+35, cfg, true, nil, true).Groups)
}

func TestGroupMonitorBoundedWindowAndLateSample(t *testing.T) {
	ring := monitorRing{capacity: 1}
	cfg := gutsconsole.MonitorConfig{Enabled: true}
	visible := map[string][]string{"live": {"a", "b"}}
	const end = 7200
	ring.record(end-1, "live", "a", counters{requestCount: 4, successCount: 4})
	ring.record(end-1, "live", "b", counters{requestCount: 10})
	first := ring.query(end, cfg, true, visible, true).Groups[0]
	assert.Equal(t, "insufficient", first.State)
	assert.Equal(t, "empty", first.Models[1].State)

	// Capacity does not stop an active pair. A late arrival must refresh
	// even a window already served to an earlier viewer.
	ring.record(end-1, "live", "a", counters{requestCount: 1})
	updated := ring.query(end, cfg, true, visible, false).Groups[0]
	assert.Equal(t, MonitorPoint{State: "warn", SuccessRate: new(80.0)}, updated.Series[59])
	assert.Equal(t, "insufficient", first.State)

	ring.record(end+3600, "live", "b", counters{requestCount: 5})
	next := ring.query(end+3660, cfg, true, visible, true).Groups[0]
	assert.Equal(t, "empty", next.Models[0].State)
	assert.Equal(t, "bad", next.Models[1].State)
	assert.Equal(t, new(int64(5)), next.SampleCount)
}

func TestGroupMonitorConcurrentLowVolumeModels(t *testing.T) {
	ring := monitorRing{capacity: maxMonitorPairs}
	cfg := gutsconsole.MonitorConfig{Enabled: true}
	visible := map[string][]string{"live": {"a", "b"}}
	const end = 3600
	start := make(chan struct{})
	var workers sync.WaitGroup
	for i := range 5 {
		workers.Go(func() {
			<-start
			ring.record(end-1, "live", visible["live"][i%2], counters{requestCount: 1, successCount: 1, totalLatencyMs: 500})
		})
	}
	var concurrent GroupMonitorResult
	workers.Go(func() {
		<-start
		concurrent = ring.query(end, cfg, true, visible, true)
	})
	close(start)
	workers.Wait()

	for _, view := range []GroupMonitorResult{concurrent, ring.query(end, cfg, true, visible, true)} {
		require.Len(t, view.Groups, 1)
		g := view.Groups[0]
		assert.Equal(t, g.MonitorPoint, g.Series[59])
		require.Len(t, g.Models, 2)
		assert.Equal(t, *g.SampleCount, *g.Models[0].SampleCount+*g.Models[1].SampleCount)
	}
	g := ring.query(end, cfg, true, visible, false).Groups[0]
	assert.Equal(t, MonitorPoint{State: "good", SuccessRate: new(100.0)}, g.Series[59])
	assert.Equal(t, new(int64(500)), g.AvgLatencyMs)
	for _, m := range g.Models {
		assert.Equal(t, MonitorSummary{MonitorPoint: MonitorPoint{State: "insufficient"}}, m.MonitorSummary)
	}
}

func TestGroupMonitorReusesOriginalSamplesAndSwitches(t *testing.T) {
	previous := config.GlobalConfig.ExportAllConfigs()
	hotBuckets.Clear()
	ResetGroupMonitor()
	t.Cleanup(func() {
		hotBuckets.Clear()
		ResetGroupMonitor()
		require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor))
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
			"perf_metrics_setting.enabled":     previous["perf_metrics_setting.enabled"],
			"perf_metrics_setting.bucket_time": previous["perf_metrics_setting.bucket_time"],
		}))
	})
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
		"perf_metrics_setting.enabled": "true", "perf_metrics_setting.bucket_time": "hour",
	}))
	require.NoError(t, gutsconsole.ApplyMonitor(`{"enabled":true,"groups":["final"]}`))
	start := time.Now().Add(-time.Second)
	info := &relaycommon.RelayInfo{
		OriginModelName: "client-name", TokenGroup: "auto", UsingGroup: "final", RetryIndex: 2,
		StartTime: start, FirstResponseTime: start.Add(100 * time.Millisecond), IsStream: true,
	}
	RecordRelayResult(t.Context(), info, nil)
	RecordRelayResult(t.Context(), info, types.NewError(errors.New("quota"), types.ErrorCodeInsufficientUserQuota))
	RecordRelayResult(t.Context(), info, types.InitOpenAIError("context_length_exceeded", 400))
	info.StreamStatus = relaycommon.NewStreamStatus()
	info.StreamStatus.RequireTerminal()
	info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonEOF, nil)
	RecordRelayResult(t.Context(), info, nil)
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	RecordRelayResult(canceled, info, nil)
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusSuccess})
	RecordTaskResult(&model.Task{
		Status: model.TaskStatusSuccess, Group: "final", Properties: model.Properties{OriginModelName: "client-name"},
		SubmitTime: start.Unix(), FinishTime: start.Unix() + 1,
	}, &relaycommon.TaskInfo{TotalTokens: 40})
	Record(Sample{Group: "final", Model: "client-name", Success: true, OutputTokens: 100, GenerationMs: 0})
	Record(Sample{Group: "auto", Model: "client-name"})
	Record(Sample{Group: "excluded", Model: "client-name"})
	visible := map[string][]string{"final": {"client-name"}, "excluded": {"client-name"}, "auto": {"client-name"}}
	now := time.Now().Unix() + 120
	view := groupMonitor.query(now, gutsconsole.MonitorConfig{Enabled: true}, true, visible, true)
	require.Len(t, view.Groups, 2)
	assert.Equal(t, "empty", view.Groups[0].State)
	g := view.Groups[1]
	assert.Equal(t, MonitorPoint{State: "warn", SuccessRate: new(80.0), SampleCount: new(int64(5))}, g.MonitorPoint)
	assert.Equal(t, new(int64(100)), g.AvgTtftMs)
	assert.Equal(t, new(40.0), g.AvgTps)
	legacy := mergedHotBuckets()
	assert.Equal(t, int64(5), legacy[bucketKey{model: "client-name", group: "final"}].requestCount)
	assert.Equal(t, int64(1), legacy[bucketKey{model: "client-name", group: "auto"}].requestCount)
	assert.Equal(t, int64(1), legacy[bucketKey{model: "client-name", group: "excluded"}].requestCount)

	require.NoError(t, gutsconsole.ApplyMonitor(`{"enabled":false,"groups":[]}`))
	Record(Sample{Group: "final", Model: "client-name"})
	assert.False(t, QueryGroupMonitor(visible, true, true).Enabled)
	assert.Equal(t, int64(6), mergedHotBuckets()[bucketKey{model: "client-name", group: "final"}].requestCount)
	require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor))
	assert.Equal(t, "empty", groupMonitor.query(now, gutsconsole.ReadMonitor(), true, visible, true).Groups[1].State)

	Record(Sample{Group: "final", Model: "client-name"})
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": "false"}))
	Record(Sample{Group: "final", Model: "client-name"})
	stopped := QueryGroupMonitor(visible, true, true)
	assert.True(t, stopped.Enabled)
	assert.False(t, stopped.Collecting)
	assert.Empty(t, stopped.Groups)
	assert.Equal(t, int64(7), mergedHotBuckets()[bucketKey{model: "client-name", group: "final"}].requestCount)
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": "true"}))
	assert.Equal(t, "empty", groupMonitor.query(now, gutsconsole.ReadMonitor(), true, visible, true).Groups[1].State)
}
