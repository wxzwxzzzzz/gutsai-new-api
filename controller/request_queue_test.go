package controller

import (
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/requestqueue"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Detect even a gzip header read while a request is waiting for admission.
type uploadProbe struct {
	io.ReadCloser
	read atomic.Bool
}

func (p *uploadProbe) Read(b []byte) (int, error) {
	p.read.Store(true)
	return p.ReadCloser.Read(b)
}

type uploadRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
	bounded  bool
}

func (w *uploadRecorder) SetReadDeadline(d time.Time) error {
	w.deadline = d
	w.bounded = w.bounded || !d.IsZero()
	return nil
}

func TestRequestQueueResponses(t *testing.T) {
	gin.SetMode(gin.TestMode)
	require.NoError(t, i18n.Init())
	t.Setenv("TEST_RESPONSES_SQL_DSN", "")
	t.Setenv("TEST_RESPONSES_LOG_SQL_DSN", "")
	user, token := setupResponsesWSRequestTest(t)
	db := model.DB
	require.NoError(t, db.AutoMigrate(&model.Ability{}, &model.Log{}, &model.Channel{}))
	require.NoError(t, db.Create(&model.Channel{Id: 1, Group: user.Group, Models: "test", Status: common.ChannelStatusEnabled}).Error)
	require.NoError(t, db.Create(&model.Ability{Group: user.Group, Model: "test", ChannelId: 1, Enabled: true}).Error)
	previous, prevLimit := requestqueue.Default, constant.MaxRequestBodyMB
	cfg := requestqueue.DefaultConfig()
	cfg.Mode = "enforce"
	cfg.MaxConcurrent, cfg.MaxWaiting, cfg.MemoryGuard = 1, 2, false
	s := requestqueue.New(cfg)
	requestqueue.Default, constant.MaxRequestBodyMB = s, 4
	t.Cleanup(func() { requestqueue.Default, constant.MaxRequestBodyMB = previous, prevLimit })

	const payload = `{"model":"test","input":"example"}`
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	_, err := io.WriteString(writer, payload)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	makeRequest := func(ctx context.Context, enc bool) (*http.Request, *uploadProbe) {
		data := []byte(payload)
		if enc {
			data = compressed.Bytes()
		}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/responses", bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer sk-"+token.Key)
		if enc {
			req.Header.Set("Content-Encoding", "gzip")
		}
		probe := &uploadProbe{ReadCloser: req.Body}
		req.Body = probe
		return req, probe
	}
	var forwarded atomic.Int32
	engine := gin.New()
	engine.Use(middleware.BodyStorageCleanup(), middleware.TokenAuth(), middleware.ModelRequestRateLimit(), middleware.ModelAdmission())
	// The real dispatcher consumes the body before the simulated upstream.
	relay := func(c *gin.Context) {
		body, err := common.GetBodyStorage(c)
		if err != nil {
			if common.IsRequestBodyTooLargeError(err) {
				c.AbortWithStatus(413)
			} else {
				c.AbortWithStatus(400)
			}
			return
		}
		data, err := body.Bytes()
		assert.NoError(t, err)
		assert.Equal(t, payload, string(data))
		assert.Empty(t, c.GetHeader("Content-Encoding"))
		// The response can stream for longer than the upload deadline.
		if w, ok := c.Writer.(interface{ Unwrap() http.ResponseWriter }); ok {
			assert.True(t, w.Unwrap().(*uploadRecorder).deadline.IsZero())
		}
		forwarded.Add(1)
		info, _ := c.Get(requestqueue.LogKey)
		c.JSON(200, info)
	}
	engine.POST("/v1/responses", middleware.RouteTaskPluginEndpoint(), relay)
	engine.POST("/v1/responses/compact", relay)
	serve := func(req *http.Request) *uploadRecorder {
		rec := &uploadRecorder{ResponseRecorder: httptest.NewRecorder()}
		engine.ServeHTTP(rec, req)
		return rec
	}
	waitForSlot := func(t *testing.T, ctx context.Context) (*requestqueue.Permit, *uploadProbe, <-chan *uploadRecorder) {
		blocker, err := s.Acquire(t.Context(), 99, "large", 64<<20)
		require.NoError(t, err)
		t.Cleanup(blocker.Release)
		req, probe := makeRequest(ctx, true)
		result := make(chan *uploadRecorder, 1)
		go func() { result <- serve(req) }()
		require.Eventually(t, func() bool { return s.Stats().Waiting == 1 }, 3*time.Second, time.Millisecond)
		require.False(t, probe.read.Load())
		return blocker, probe, result
	}

	t.Run("ordinary requests wait behind gzip; decode only after admission", func(t *testing.T) {
		blocker, probe, done := waitForSlot(t, t.Context())
		req, normal := makeRequest(t.Context(), false)
		res := serve(req)
		require.Equal(t, 429, res.Code, "ordinary requests share the same user waiting room")
		assert.False(t, normal.read.Load())
		require.False(t, probe.read.Load())
		blocker.Release()
		res = <-done
		require.Equal(t, 200, res.Code)
		require.True(t, probe.read.Load())
		assert.True(t, res.bounded)
		assert.True(t, res.deadline.IsZero())
		var info requestqueue.Observation
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &info))
		require.Equal(t, "unknown", info.Class)
		require.NotNil(t, info.WaitMS)
		assert.Positive(t, *info.WaitMS)
		assert.Equal(t, common.GetPointer(int64(len(payload))), info.BodyBytes)
		assert.Equal(t, common.GetPointer(int64(compressed.Len())), info.DeclaredBytes)
		assert.Zero(t, s.Stats().Active)
	})
	t.Run("multiple keys share a queue and cancellations do not relay", func(t *testing.T) {
		before := forwarded.Load()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		blocker, probe, done := waitForSlot(t, ctx)
		defer blocker.Release()
		alt := &model.Token{UserId: user.Id, Key: "alternate", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 100}
		require.NoError(t, db.Create(alt).Error)
		req, second := makeRequest(t.Context(), false)
		req.Header.Set("Authorization", "Bearer sk-"+alt.Key)
		req.ContentLength = -1
		res := serve(req)
		require.Equal(t, 429, res.Code)
		assert.Equal(t, "2", res.Header().Get("Retry-After"))
		assert.False(t, second.read.Load())
		cancel()
		assert.Equal(t, 499, (<-done).Code)
		assert.False(t, probe.read.Load())
		assert.Zero(t, s.Stats().Waiting)
		assert.Equal(t, before, forwarded.Load())
	})
	t.Run("expired or revoked credentials are rechecked", func(t *testing.T) {
		before := forwarded.Load()
		for _, fields := range []map[string]any{{"status": common.TokenStatusDisabled}, {"expired_time": 1}} {
			blocker, probe, done := waitForSlot(t, t.Context())
			require.NoError(t, db.Model(&model.Token{}).Where("id = ?", token.Id).Updates(fields).Error)
			blocker.Release()
			assert.Equal(t, 401, (<-done).Code)
			assert.False(t, probe.read.Load())
			assert.Zero(t, s.Stats().Active)
			require.NoError(t, db.Model(&model.Token{}).Where("id = ?", token.Id).Updates(map[string]any{"status": common.TokenStatusEnabled, "expired_time": -1}).Error)
		}
		assert.Equal(t, before, forwarded.Load())
	})
	t.Run("reconfiguration drains without forwarding or consuming", func(t *testing.T) {
		before := forwarded.Load()
		blocker, probe, done := waitForSlot(t, t.Context())
		defer blocker.Release()
		s.Configure(requestqueue.DefaultConfig())
		defer s.Configure(cfg)
		res := <-done
		require.Equal(t, 503, res.Code)
		assert.Contains(t, res.Body.String(), "request_queue_changed")
		assert.False(t, probe.read.Load())
		assert.Equal(t, before, forwarded.Load())
		req, _ := makeRequest(t.Context(), true)
		assert.Equal(t, "null", serve(req).Body.String())
	})
	t.Run("timeout or oversize never reaches relay", func(t *testing.T) {
		short := cfg
		short.WaitSeconds = 1
		s.Configure(short)
		defer s.Configure(cfg)
		before := forwarded.Load()
		blocker, probe, done := waitForSlot(t, t.Context())
		res := <-done
		blocker.Release()
		require.Equal(t, 503, res.Code)
		assert.Contains(t, res.Body.String(), "request_queue_timeout")
		assert.False(t, probe.read.Load())
		req, probe := makeRequest(t.Context(), false)
		req.ContentLength = 5 << 20
		require.Equal(t, 413, serve(req).Code)
		assert.False(t, probe.read.Load())
		assert.Equal(t, before, forwarded.Load())
		assert.Zero(t, s.Stats().Active)
		saved, err := model.GetTokenById(token.Id)
		require.NoError(t, err)
		assert.Equal(t, token.RemainQuota, saved.RemainQuota)
		var count int64
		require.NoError(t, db.Model(&model.Log{}).Count(&count).Error)
		assert.Zero(t, count)
	})
	t.Run("oversized decoded body and bad gzip release their slot", func(t *testing.T) {
		before := forwarded.Load()
		var oversized bytes.Buffer
		w := gzip.NewWriter(&oversized)
		_, err := w.Write(bytes.Repeat([]byte(" "), (constant.MaxRequestBodyMB<<20)+1))
		require.NoError(t, err)
		require.NoError(t, w.Close())
		for _, tc := range []struct {
			data []byte
			want int
		}{{oversized.Bytes(), http.StatusRequestEntityTooLarge}, {[]byte("invalid gzip"), http.StatusBadRequest}} {
			req, _ := makeRequest(t.Context(), true)
			req.Body = io.NopCloser(bytes.NewReader(tc.data))
			req.ContentLength = int64(len(tc.data))
			res := serve(req)
			require.Equal(t, tc.want, res.Code)
			assert.True(t, res.deadline.IsZero())
			assert.Zero(t, s.Stats().Active)
			assert.Equal(t, before, forwarded.Load())
		}
	})
	t.Run("observe never waits or fabricates a wait time", func(t *testing.T) {
		observe := cfg
		observe.Mode = "observe"
		s.Configure(observe)
		defer s.Configure(cfg)
		p, err := s.Acquire(t.Context(), user.Id, "large", 70<<20)
		require.NoError(t, err)
		defer p.Release()
		req, _ := makeRequest(t.Context(), true)
		res := serve(req)
		require.Equal(t, 200, res.Code)
		assert.Contains(t, res.Body.String(), `"mode":"observe"`)
		assert.Contains(t, res.Body.String(), `"class":"unknown"`)
		assert.NotContains(t, res.Body.String(), "wait_ms")
		assert.False(t, res.bounded)
	})
	t.Run("only successfully decoded uploads return unused capacity", func(t *testing.T) {
		guarded := cfg
		guarded.MemoryGuard = true
		s.Configure(guarded)
		defer s.Configure(cfg)
		s.SetMemory(common.QueueMemory{HostMiB: 4096})
		engine.POST("/queue-probe", func(c *gin.Context) {
			info := c.MustGet(requestqueue.LogKey).(*requestqueue.Observation)
			assert.Equal(t, "unknown", info.Class, "retain the admission decision for the log")
			c.JSON(http.StatusOK, s.Stats())
		})
		for _, encoding := range []string{"gzip", "unsupported", ""} {
			req, _ := makeRequest(t.Context(), encoding == "gzip")
			req.URL.Path = "/queue-probe"
			req.Header.Set("Content-Encoding", encoding)
			req.ContentLength = -1
			res := serve(req)
			require.Equal(t, http.StatusOK, res.Code)
			var stats requestqueue.Stats
			require.NoError(t, common.Unmarshal(res.Body.Bytes(), &stats))
			assert.Equal(t, 1, stats.Active)
			if encoding == "unsupported" {
				assert.Equal(t, 1, stats.Unknown)
			} else {
				assert.Equal(t, 1, stats.Normal)
			}
			assert.Zero(t, s.Stats().Active)
		}
	})
	t.Run("mixed routes and compact requests use the same global slots", func(t *testing.T) {
		blocker, probe, done := waitForSlot(t, t.Context())
		require.NoError(t, db.Create(&model.Channel{Id: 2, Group: user.Group, Models: "other", Status: common.ChannelStatusEnabled}).Error)
		require.NoError(t, db.Create(&model.Ability{Group: user.Group, Model: "other", ChannelId: 2, Enabled: true}).Error)
		blocker.Release()
		require.Equal(t, 200, (<-done).Code)
		assert.True(t, probe.read.Load())
		req, _ := makeRequest(t.Context(), false)
		req.URL.Path += "/compact"
		res := serve(req)
		require.Equal(t, 200, res.Code)
		assert.Contains(t, res.Body.String(), `"class":"normal"`)
		assert.Zero(t, s.Stats().Active)
	})
	t.Run("custom account shares its cap across keys and sizes", func(t *testing.T) {
		sc := cfg
		sc.MaxConcurrent = 3
		s.Configure(sc)
		defer s.Configure(cfg)
		require.NoError(t, db.Model(user).Update("request_queue_concurrency", 2).Error)
		defer func() { require.NoError(t, db.Model(user).Update("request_queue_concurrency", 0).Error) }()
		alt := model.Token{UserId: user.Id, Key: "queuealt", Status: common.TokenStatusEnabled, ExpiredTime: -1, RemainQuota: 100}
		require.NoError(t, db.Create(&alt).Error)
		a, err := s.AcquireIfCurrent(t.Context(), user.Id, 2, "large", 64<<20, sc)
		require.NoError(t, err)
		defer a.Release()
		req, _ := makeRequest(t.Context(), false)
		require.Equal(t, 200, serve(req).Code, "custom limit permits a second slot")
		b, err := s.AcquireIfCurrent(t.Context(), user.Id, 2, "medium", 16<<20, sc)
		require.NoError(t, err)
		defer b.Release()
		req, probe := makeRequest(t.Context(), false)
		req.Header.Set("Authorization", "Bearer sk-"+alt.Key)
		req.URL.Path += "/compact"
		result := make(chan *uploadRecorder, 1)
		go func() { result <- serve(req) }()
		require.Eventually(t, func() bool { return s.Stats().Waiting == 1 }, 3*time.Second, time.Millisecond)
		assert.False(t, probe.read.Load())
		a.Release()
		res := <-result
		require.Equal(t, 200, res.Code)
		assert.True(t, probe.read.Load())
		assert.NotContains(t, res.Body.String(), `"wait_ms":0`)
	})
	t.Run("websocket turns share HTTP capacity without caching their envelope", func(t *testing.T) {
		runner, _ := newResponsesWSTestRunner(t, token)
		blocker, err := s.Acquire(t.Context(), 99, "normal", 1)
		require.NoError(t, err)
		defer blocker.Release()
		result := make(chan *types.NewAPIError, 1)
		req, probe := makeRequest(t.Context(), false)
		go func() {
			result <- runner(req, "queue-ws", func(c *gin.Context) *types.NewAPIError {
				assert.Equal(t, 1, s.Stats().Active)
				assert.False(t, probe.read.Load())
				_, cached := c.Get(common.KeyBodyStorage)
				assert.False(t, cached)
				return nil
			})
		}()
		require.Eventually(t, func() bool { return s.Stats().Waiting == 1 }, 3*time.Second, time.Millisecond)
		blocker.Release()
		require.Nil(t, <-result)
		assert.Zero(t, s.Stats().Active)
	})
}

// Verify the same persisted option, account limits and role projections
// on all primary dialects. The shared fixture only accepts isolated loopback DBs.
func TestRequestQueueDatabaseMatrix(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		kind, env string
		typ       common.DatabaseType
	}{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "AUDIT_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "AUDIT_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			dsn := os.Getenv(tc.env)
			if tc.env != "" && dsn == "" {
				t.Skip(tc.env + " is not configured")
			}
			db, _ := newAuditTestDatabase(t, tc.kind, dsn)
			useLogExportDatabases(t, db, db, tc.typ, tc.typ)
			if tc.kind == "sqlite" {
				conn, err := db.DB()
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, conn.Close()) })
			}
			require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SystemTask{}, &model.Ability{}, &model.User{}, &model.Log{}, &model.Channel{}, &model.AuditLog{}))
			versionSQL := "SELECT version()"
			if tc.kind == "sqlite" {
				versionSQL = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
			t.Logf("queue database: %s %s", tc.kind, version)
			oldScheduler := requestqueue.Default
			oldLog, oldExport := common.LogConsumeEnabled, common.DataExportEnabled
			common.OptionMapRWMutex.Lock()
			previousOptions := common.OptionMap
			common.OptionMap = maps.Clone(model.CurrentRequestPolicy().Options)
			common.OptionMapRWMutex.Unlock()
			requestqueue.Default = requestqueue.New(requestqueue.DefaultConfig())
			common.LogConsumeEnabled, common.DataExportEnabled = true, false
			t.Cleanup(func() {
				requestqueue.Default = oldScheduler
				common.LogConsumeEnabled, common.DataExportEnabled = oldLog, oldExport
				common.OptionMapRWMutex.Lock()
				common.OptionMap = previousOptions
				common.OptionMapRWMutex.Unlock()
			})
			cfg := requestqueue.DefaultConfig()
			cfg.Mode = "observe"
			encoded, err := common.Marshal(cfg)
			require.NoError(t, err)
			payload, err := common.Marshal(OptionUpdateRequest{Key: requestqueue.OptionKey, Value: string(encoded)})
			require.NoError(t, err)
			rec := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(rec)
			c.Request = httptest.NewRequest(http.MethodPut, "/api/option/", bytes.NewReader(payload))
			c.Set("id", 1)
			c.Set("role", common.RoleRootUser)
			UpdateOption(c)
			require.Equal(t, 200, rec.Code)
			require.Contains(t, rec.Body.String(), `"success":true`)
			require.Equal(t, cfg, requestqueue.Default.Config())
			assert.Error(t, model.UpdateOption(requestqueue.OptionKey, `{"mode":"enforce"}`))
			assert.Error(t, model.UpdateOptionsBulk(map[string]string{requestqueue.OptionKey: string(encoded), "another": "value"}))
			requestqueue.Default.Configure(requestqueue.DefaultConfig())
			require.NoError(t, model.LoadOptionsFromDatabase())
			require.Equal(t, cfg, requestqueue.Default.Config())
			p, err := requestqueue.Default.Acquire(t.Context(), 2, "normal", 12)
			require.NoError(t, err)
			defer p.Release()
			for _, pat := range []bool{false, true} {
				out := httptest.NewRecorder()
				ctx, _ := gin.CreateTestContext(out)
				ctx.Request = httptest.NewRequest(http.MethodGet, "/api/performance/stats", nil)
				ctx.Set("id", 1)
				ctx.Set("role", common.RoleRootUser)
				ctx.Set("use_access_token", pat)
				ctx.Set("access_token_scopes", []string{"ops:read"})
				GetPerformanceStats(ctx)
				require.Equal(t, "no-store", out.Header().Get("Cache-Control"))
				var snapshot struct {
					Data PerformanceStats `json:"data"`
				}
				require.NoError(t, common.Unmarshal(out.Body.Bytes(), &snapshot))
				assert.Equal(t, cfg, snapshot.Data.RequestQueue.Config)
				assert.Equal(t, 1, snapshot.Data.RequestQueue.Stats.Active)
				if pat {
					assert.Zero(t, snapshot.Data.RequestQueue.Stats.TopUserID)
				} else {
					assert.Equal(t, 2, snapshot.Data.RequestQueue.Stats.TopUserID)
				}
			}
			p.Release()
			account := model.User{Id: 2, Username: "queue-user", Status: common.UserStatusEnabled, AffCode: "queue"}
			require.NoError(t, db.Create(&account).Error)
			for _, limit := range []int{7, 0} {
				require.NoError(t, account.EditWithTx(db, false, &limit))
				cached, err := model.GetUserCache(account.Id)
				require.NoError(t, err)
				assert.Equal(t, limit, cached.RequestQueueConcurrency)
				assert.EqualValues(t, 1, cached.AuthVersion)
			}
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
			c.Set("id", 2)
			size, wait := int64(70000000), int64(381)
			c.Set(requestqueue.LogKey, &requestqueue.Observation{Mode: "observe", Class: "large", BodyBytes: &size})
			model.RecordErrorLog(c, 2, 9, "a", "example", "upstream failed", 10, 5, false, "dedicated", nil)
			c.Set(requestqueue.LogKey, &requestqueue.Observation{Mode: "enforce", Class: "large", BodyBytes: &size, WaitMS: &wait})
			model.RecordConsumeLog(c, 2, model.RecordConsumeLogParams{TokenId: 10, ChannelId: 9, Quota: 7, PromptTokens: 22, UseTimeSeconds: 5})
			var logs []*model.Log
			require.NoError(t, db.Order("id desc").Find(&logs).Error)
			require.Len(t, logs, 2)
			model.FormatAdminLogs(logs)
			assert.Contains(t, logs[0].Other, `"body_bytes":70000000`)
			assert.Contains(t, logs[0].Other, `"wait_ms":381`)
			assert.Contains(t, logs[1].Other, `"mode":"observe"`)
			assert.NotContains(t, logs[1].Other, "wait_ms")
			self, err := model.GetLogByTokenId(10, 2)
			require.NoError(t, err)
			require.Len(t, self, 2)
			assert.Equal(t, 7, self[0].Quota)
			assert.Equal(t, 22, self[0].PromptTokens)
			assert.Equal(t, 5, self[0].UseTime)
			assert.JSONEq(t, `{"queue_wait_ms":381}`, self[0].Other)
			assert.JSONEq(t, `{}`, self[1].Other)
			require.NoError(t, db.Where(&model.Option{Key: requestqueue.OptionKey}).Delete(&model.Option{}).Error)
			require.NoError(t, model.LoadOptionsFromDatabase())
			assert.Equal(t, "off", requestqueue.Default.Config().Mode)
			require.NoError(t, db.Migrator().DropTable(&model.Option{}))
			require.Error(t, model.UpdateOption(requestqueue.OptionKey, string(encoded)))
			assert.Equal(t, "off", requestqueue.Default.Config().Mode, "persistence failure must not enable the queue")
		})
	}
}

func TestRequestQueuePlaygroundRejectsRevokedSession(t *testing.T) {
	user, _ := setupSecurityEnrollmentTest(t)
	bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "queue-test")
	require.NoError(t, err)
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	prev := requestqueue.Default
	cfg := requestqueue.DefaultConfig()
	cfg.Mode, cfg.MaxConcurrent = "enforce", 1
	s := requestqueue.New(cfg)
	requestqueue.Default = s
	t.Cleanup(func() { requestqueue.Default = prev })
	engine := gin.New()
	engine.POST("/pg/chat/completions", middleware.BodyStorageCleanup(), middleware.UserAuth(), middleware.ModelAdmission(), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	blocker, err := s.Acquire(t.Context(), 901, "normal", 1)
	require.NoError(t, err)
	defer blocker.Release()
	req := httptest.NewRequest(http.MethodPost, "/pg/chat/completions", bytes.NewReader([]byte("{}")))
	req.Header.Set("Authorization", "Bearer "+bundle.AccessToken)
	probe := &uploadProbe{ReadCloser: req.Body}
	req.Body = probe
	result := make(chan int, 1)
	go func() { rec := httptest.NewRecorder(); engine.ServeHTTP(rec, req); result <- rec.Code }()
	require.Eventually(t, func() bool { return s.Stats().Waiting == 1 }, 3*time.Second, time.Millisecond)
	revoked, err := model.RevokeUserSession(user.Id, identity.SessionID, "queue-test")
	require.NoError(t, err)
	require.True(t, revoked)
	blocker.Release()
	assert.Equal(t, http.StatusUnauthorized, <-result)
	assert.False(t, probe.read.Load())
	assert.Zero(t, s.Stats().Active)
}
