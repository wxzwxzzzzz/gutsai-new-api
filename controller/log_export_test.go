package controller

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// callLogHandler runs a log handler as the given user and returns the JSON
// lines of the response.
func callLogHandler(t *testing.T, handler gin.HandlerFunc, userId int, role int, query string) []map[string]any {
	t.Helper()
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/log?"+query, nil)
	ctx.Set("id", userId)
	ctx.Set("role", role)
	handler(ctx)
	var lines []map[string]any
	for line := range strings.SplitSeq(strings.TrimSpace(recorder.Body.String()), "\n") {
		var value map[string]any
		require.NoError(t, common.UnmarshalJsonStr(line, &value))
		lines = append(lines, value)
	}
	return lines
}

func exportedRequestIds(lines []map[string]any) []any {
	ids := make([]any, 0, len(lines))
	for _, line := range lines[:len(lines)-1] {
		ids = append(ids, line["request_id"])
	}
	return ids
}

// seedExportLogs stores logs of two users: three in the last hour and one
// from 400 days ago.
func seedExportLogs(t *testing.T, mainDB *gorm.DB, logDB *gorm.DB, now int64) {
	t.Helper()
	require.NoError(t, mainDB.Create(&model.Channel{Id: 9, Name: "primary"}).Error)
	logs := []model.Log{
		{UserId: 1, Username: "alice", CreatedAt: now - 3600, Type: model.LogTypeConsume, ModelName: "gpt-a", ChannelId: 9, Quota: 10, RequestId: "a-1", UpstreamRequestId: "upstream-a", Other: `{"admin_info":{"use_channel":["9"]}}`},
		{UserId: 2, Username: "bob", CreatedAt: now - 1800, Type: model.LogTypeConsume, ModelName: "gpt-b", ChannelId: 9, Quota: 20, RequestId: "b-1"},
		{UserId: 1, Username: "alice", CreatedAt: now - 60, Type: model.LogTypeError, ModelName: "gpt-a", RequestId: "a-2"},
		{UserId: 1, Username: "alice", CreatedAt: now - 400*24*3600, Type: model.LogTypeConsume, ModelName: "gpt-a", RequestId: "a-old"},
	}
	for i := range logs {
		require.NoError(t, logDB.Create(&logs[i]).Error)
	}
}

func useLogExportDatabases(t *testing.T, mainDB *gorm.DB, logDB *gorm.DB, mainType common.DatabaseType, logType common.DatabaseType) {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis, previousMemory := common.RedisEnabled, common.MemoryCacheEnabled
	model.DB, model.LOG_DB = mainDB, logDB
	common.SetDatabaseTypes(mainType, logType)
	common.RedisEnabled, common.MemoryCacheEnabled = false, false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled, common.MemoryCacheEnabled = previousRedis, previousMemory
	})
}

func TestLogExportDatabaseMatrix(t *testing.T) {
	gin.SetMode(gin.TestMode)
	previousMaster := common.IsMasterNode
	common.IsMasterNode = true
	t.Cleanup(func() { common.IsMasterNode = previousMaster })
	for _, tc := range []struct {
		kind, env string
		typ       common.DatabaseType
	}{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "AUDIT_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "AUDIT_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
		{"clickhouse", "AUDIT_CLICKHOUSE_DSN", common.DatabaseTypeClickHouse},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			dsn := os.Getenv(tc.env)
			if tc.env != "" && dsn == "" {
				t.Skip(tc.env + " is not configured")
			}
			db, isolatedDSN := newAuditTestDatabase(t, tc.kind, dsn)
			mainDB, mainType := db, tc.typ
			if tc.kind == "clickhouse" {
				mainDB, _ = newAuditTestDatabase(t, "sqlite", "")
				mainType = common.DatabaseTypeSQLite
			}
			useLogExportDatabases(t, mainDB, db, mainType, tc.typ)
			require.NoError(t, mainDB.AutoMigrate(&model.Channel{}, &model.User{}))
			require.NoError(t, mainDB.Create(&model.User{Id: 1, Username: "renamed", Email: "alice@example.com", AffCode: "alice"}).Error)
			require.NoError(t, mainDB.Create(&model.User{Id: 2, Username: "bob", Email: "old@example.com", AffCode: "bob"}).Error)
			require.NoError(t, mainDB.Delete(&model.User{}, 2).Error)
			if tc.kind == "sqlite" {
				previousPath := common.SQLitePath
				t.Cleanup(func() { common.SQLitePath = previousPath })
				common.SQLitePath, isolatedDSN = isolatedDSN, "local"
			}
			if tc.kind != "clickhouse" {
				require.NoError(t, db.AutoMigrate(&model.Log{}))
			}
			t.Setenv("LOG_SQL_DSN", isolatedDSN)
			require.NoError(t, model.InitLogDB())
			pool, err := model.LOG_DB.DB()
			require.NoError(t, err)
			t.Cleanup(func() { _ = pool.Close() })
			versionSQL := "SELECT version()"
			if tc.kind == "sqlite" {
				versionSQL = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, model.LOG_DB.Raw(versionSQL).Scan(&version).Error)
			t.Logf("log database: %s %s", tc.kind, version)
			now := time.Now().Unix()
			seedExportLogs(t, mainDB, model.LOG_DB, now)
			query := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-2*24*3600, now+3600)

			selfQuery := query + "&include_user_info=true&user_id=2&username=bob&channel=42&upstream_request_id=wrong"
			listed := callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, selfQuery)[0]
			require.Equal(t, true, listed["success"])
			assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])
			stat := callLogHandler(t, GetLogsSelfStat, 1, common.RoleCommonUser, selfQuery)[0]
			require.Equal(t, true, stat["success"])
			assert.EqualValues(t, 10, stat["data"].(map[string]any)["quota"])
			listed = callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query+"&username=alice")[0]
			require.Equal(t, true, listed["success"])
			assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])
			listed = callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query+"&include_user_info=true")[0]
			require.Equal(t, true, listed["success"])
			items := listed["data"].(map[string]any)["items"].([]any)
			require.Len(t, items, 3)
			for _, i := range []int{0, 2} {
				row := items[i].(map[string]any)
				assert.EqualValues(t, 1, row["user_id"])
				assert.Equal(t, "alice", row["username"])
				assert.Equal(t, "alice@example.com", row["user_email"])
			}
			assert.Equal(t, true, items[1].(map[string]any)["user_deleted"])
			assert.NotContains(t, items[1], "user_email")
			assert.Equal(t, "upstream-a", items[2].(map[string]any)["upstream_request_id"])

			own := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, selfQuery)
			require.Len(t, own, 3)
			assert.Equal(t, []any{"a-2", "a-1"}, exportedRequestIds(own))
			assert.Equal(t, map[string]any{"success": true, "message": "", "data": map[string]any{"count": float64(2)}}, own[2])
			assert.Equal(t, float64(1), own[0]["id"], "user exports carry list positions, not row ids")
			assert.Empty(t, own[1]["channel_name"])
			assert.Zero(t, own[1]["channel"])
			assert.NotContains(t, own[1], "upstream_request_id")
			assert.NotContains(t, own[1], "user_email")
			assert.NotContains(t, own[1]["other"], "admin_info")

			all := callLogHandler(t, ExportAllLogs, 3, common.RoleAdminUser, query+"&model_name=gpt-%25&include_user_info=true")
			require.Len(t, all, 4)
			assert.Equal(t, []any{"a-2", "b-1", "a-1"}, exportedRequestIds(all))
			assert.Equal(t, "primary", all[2]["channel_name"])
			assert.Equal(t, "upstream-a", all[2]["upstream_request_id"])
			assert.NotContains(t, all[2], "user_email")
			assert.NotContains(t, all[1], "user_deleted")
			assert.Contains(t, all[2]["other"], "admin_info")
			assert.Equal(t, true, all[3]["success"])

			t.Run("usage statistics", verifyLogStatsUserScope)

			t.Run("database outage", func(t *testing.T) {
				verifyDatabaseOutageResponses(t, query)
			})
		})
	}
}

func verifyLogStatsUserScope(t *testing.T) {
	const username = "usage%"
	now := time.Now().Unix()
	logs := []model.Log{
		{UserId: 41, Username: "before-rename", Type: model.LogTypeConsume, CreatedAt: now - 300, Quota: 11},
		{UserId: 41, Username: username, Type: model.LogTypeConsume, CreatedAt: now, Quota: 2, PromptTokens: 3, CompletionTokens: 4},
		{UserId: 42, Username: "usage-team", Type: model.LogTypeConsume, CreatedAt: now - 300, Quota: 23},
		{UserId: 42, Username: "usage-team", Type: model.LogTypeConsume, CreatedAt: now, Quota: 5, PromptTokens: 8, CompletionTokens: 2},
	}
	require.NoError(t, model.LOG_DB.Create(&logs).Error)

	selfStat := func(c *gin.Context) {
		c.Set("username", username)
		GetLogsSelfStat(c)
	}
	historical := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-600, now-120)
	own := callLogHandler(t, selfStat, 41, common.RoleCommonUser, historical)[0]
	require.Equal(t, true, own["success"])
	assert.Equal(t, map[string]any{"quota": 11.0, "rpm": 1.0, "tpm": 7.0}, own["data"])

	missingID := callLogHandler(t, selfStat, 0, common.RoleCommonUser, "")[0]
	assert.Equal(t, false, missingID["success"])

	admin := callLogHandler(t, GetLogsStat, 3, common.RoleAdminUser, "username=usage%25")[0]
	require.Equal(t, true, admin["success"])
	assert.Equal(t, map[string]any{"quota": 30.0, "rpm": 2.0, "tpm": 17.0}, admin["data"])
}

func TestAdminLogProfilesAreOptionalAndPageLocal(t *testing.T) {
	mainDB, _ := newAuditTestDatabase(t, "sqlite", "")
	logDB, _ := newAuditTestDatabase(t, "sqlite", "")
	useLogExportDatabases(t, mainDB, logDB, common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	require.NoError(t, mainDB.AutoMigrate(&model.User{}))
	require.NoError(t, logDB.AutoMigrate(&model.Log{}))
	require.NoError(t, mainDB.Create(&[]model.User{
		{Id: 1, Username: "current", Email: "one@example.com", AffCode: "one"},
		{Id: 2, Username: "blank", Email: "  ", AffCode: "two"},
		{Id: 3, Username: "peer", Role: common.RoleAdminUser, Email: "peer@example.com", AffCode: "three"},
		{Id: 4, Username: "root", Role: common.RoleRootUser, Email: "root@example.com", AffCode: "four"},
	}).Error)
	for i, id := range []int{99, 3, 4, 2, 1, 1} {
		require.NoError(t, logDB.Create(&model.Log{UserId: id, CreatedAt: int64(i + 1), Username: "historical"}).Error)
	}
	var readSizes []int64
	require.NoError(t, mainDB.Callback().Query().After("gorm:query").Register("test:profile_reads", func(tx *gorm.DB) {
		readSizes = append(readSizes, tx.RowsAffected)
	}))
	const include = "include_user_info=true&page_size=3"
	plain := callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, "page_size=3")
	assert.Equal(t, plain, callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, "page_size=3&include_user_info=false"))
	callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, include+"&p=3")
	assert.Empty(t, readSizes, "no main database query without an opt-in and a non-empty page")
	page := callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, include)[0]["data"].(map[string]any)
	assert.Equal(t, []int64{2}, readSizes, "one batch for the two owners on this page only")
	assert.EqualValues(t, 6, page["total"])
	items := page["items"].([]any)
	require.Len(t, items, 3)
	assert.Equal(t, "one@example.com", items[0].(map[string]any)["user_email"])
	assert.NotContains(t, items[2], "user_email")
	assert.NotContains(t, items[2], "user_deleted")
	second := callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, include+"&p=2")
	assert.Equal(t, callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, "page_size=3&p=2"), second, "peers, root and missing accounts get no profile")
	root := callLogHandler(t, GetAllLogs, 4, common.RoleRootUser, include+"&p=2")[0]["data"].(map[string]any)["items"].([]any)
	require.Len(t, root, 3)
	assert.Equal(t, "peer@example.com", root[1].(map[string]any)["user_email"])
	assert.NotContains(t, root[2], "user_deleted", "missing is not deleted")

	sqlDB, err := mainDB.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDB.Close())
	assert.Equal(t, plain, callLogHandler(t, GetAllLogs, 7, common.RoleAdminUser, include), "failed enrichment must not change the log page")
}

func TestLogReadersAndProfileScopes(t *testing.T) {
	admin, legacy := setupAccessTokenAudit(t)
	t.Setenv("LOG_SQL_DSN", "")
	require.NoError(t, model.InitLogDB())
	require.NoError(t, model.DB.AutoMigrate(&model.Token{}, &model.Channel{}))
	owner := &model.User{Username: "current", Email: "owner@example.com", AffCode: "owner", Role: common.RoleCommonUser}
	require.NoError(t, model.DB.Create(owner).Error)
	key := model.Token{Key: "logreadtestkey", UserId: owner.Id, Status: common.TokenStatusEnabled}
	require.NoError(t, model.DB.Create(&key).Error)
	now := time.Now().Unix()
	require.NoError(t, model.LOG_DB.Create(&[]model.Log{
		{UserId: owner.Id, Username: "prior", TokenId: key.Id, Type: model.LogTypeConsume, CreatedAt: now, Quota: 5, PromptTokens: 2, CompletionTokens: 1, ChannelId: 9, RequestId: "mine", UpstreamRequestId: "private-id", Other: `{"admin_info":{"secret":1},"audit_info":{},"root_info":{}}`},
		{UserId: owner.Id, Username: "prior", TokenId: key.Id + 1, Type: model.LogTypeConsume, CreatedAt: now, Quota: 7, PromptTokens: 3, RequestId: "other-key"},
		{UserId: admin.Id, Username: owner.Username, TokenId: key.Id, Type: model.LogTypeConsume, CreatedAt: now, Quota: 99, PromptTokens: 40, RequestId: "other-owner"},
	}).Error)
	_, session := createAccessTokenTestSession(t, admin.Id, "admin-log")
	_, personal := createAccessTokenTestSession(t, owner.Id, "own-log")
	logOnly, _ := createScopedAccessToken(t, admin.Id, 0, "log:read")
	userOnly, _ := createScopedAccessToken(t, admin.Id, 0, "user:read")
	both, _ := createScopedAccessToken(t, admin.Id, 0, "log:read", "user:read")
	router := gin.New()
	router.GET("/api/log/", middleware.AdminAuth(), GetAllLogs)
	router.GET("/api/log/self", middleware.UserAuth(), GetUserLogs)
	router.GET("/api/log/self/stat", middleware.UserAuth(), GetLogsSelfStat)
	router.GET("/api/log/token", middleware.TokenAuthReadOnly(), GetLogByKey)
	const path = "/api/log/?include_user_info=true&upstream_request_id=private-id"
	for _, credential := range []string{userOnly, personal} {
		response := accessTokenRequest(router, http.MethodGet, path, credential, "", "")
		assert.Equal(t, http.StatusForbidden, response.Code)
	}
	for _, credential := range []string{session, both, logOnly, legacy} {
		response := accessTokenRequest(router, http.MethodGet, path, credential, "", "")
		require.Equal(t, http.StatusOK, response.Code)
		var result struct {
			Data struct{ Items []map[string]any }
		}
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
		require.Len(t, result.Data.Items, 1)
		item := result.Data.Items[0]
		assert.Equal(t, "mine", item["request_id"])
		assert.Contains(t, item["other"], "admin_info")
		assert.NotContains(t, item["other"], "root_info")
		if credential == session || credential == both {
			assert.Equal(t, owner.Email, item["user_email"])
			assert.Contains(t, response.Header().Get("Cache-Control"), "no-store")
		} else {
			assert.NotContains(t, item, "user_email")
			assert.NotContains(t, item, "user_deleted")
		}
	}
	const query = "?user_id=1&username=wrong&channel=42&upstream_request_id=wrong&include_user_info=true"
	self := accessTokenRequest(router, http.MethodGet, "/api/log/self"+query, personal, "", "")
	token := accessTokenRequest(router, http.MethodGet, "/api/log/token"+query, "sk-"+key.Key, "", "")
	for _, response := range []*httptest.ResponseRecorder{self, token} {
		require.Equal(t, http.StatusOK, response.Code)
		body := response.Body.String()
		assert.Contains(t, body, `"request_id":"mine"`)
		assert.Contains(t, body, `"channel":0`)
		for _, field := range []string{"other-owner", "private-id", "upstream_request_id", "admin_info", "audit_info", "root_info", "user_email", "user_deleted", `"channel":9`} {
			assert.NotContains(t, body, field)
		}
	}
	assert.Contains(t, self.Body.String(), "other-key")
	assert.NotContains(t, token.Body.String(), "other-key")
	adminSelf := accessTokenRequest(router, http.MethodGet, "/api/log/self"+query, session, "", "")
	assert.Contains(t, adminSelf.Body.String(), "other-owner")
	assert.NotContains(t, adminSelf.Body.String(), "mine")
	assert.NotContains(t, adminSelf.Body.String(), "user_email")
	stat := accessTokenRequest(router, http.MethodGet, "/api/log/self/stat"+query, personal, "", "")
	assert.JSONEq(t, `{"success":true,"message":"","data":{"quota":12,"rpm":2,"tpm":6}}`, stat.Body.String())
	for _, handler := range []gin.HandlerFunc{GetUserLogs, GetLogsSelfStat} {
		assert.Equal(t, false, callLogHandler(t, handler, 0, common.RoleCommonUser, "")[0]["success"])
	}
}

type unavailableQueryPool struct {
	gorm.ConnPool
	cause error
}

func (p unavailableQueryPool) QueryContext(context.Context, string, ...any) (*sql.Rows, error) {
	return nil, p.cause
}

func verifyDatabaseOutageResponses(t *testing.T, query string) {
	t.Helper()
	mainDB, logDB := model.DB, model.LOG_DB
	t.Cleanup(func() { model.DB, model.LOG_DB = mainDB, logDB })
	outage := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(10, 23, 47, 81), Port: 5900}, Err: os.ErrDeadlineExceeded}
	unavailable := logDB.Session(&gorm.Session{Context: t.Context()})
	unavailable.Statement.ConnPool = unavailableQueryPool{unavailable.Statement.ConnPool, outage}

	const message = "Database error, please contact the administrator"
	want := map[string]any{"success": false, "message": message, "message_key": message}
	if !common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		model.DB = unavailable
		// The log query succeeds, then reading the channel names fails.
		assert.Equal(t, want, callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query)[0])
		assert.Equal(t, want, callLogHandler(t, GetUserQuotaDates, 1, common.RoleCommonUser, query)[0])
		assert.Equal(t, want, callLogHandler(t, GetDashboardPerfMetricsSummary, 3, common.RoleAdminUser, query)[0])
	}
	model.DB, model.LOG_DB = mainDB, unavailable
	assert.Equal(t, want, callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query)[0])
	invalid := callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, "model_name=%25%25")[0]
	assert.Equal(t, "The search pattern cannot contain consecutive % wildcards", invalid["message_key"])

	var count int
	err := unavailable.Raw("SELECT 1").Scan(&count).Error
	require.ErrorIs(t, err, outage)
	assert.EqualError(t, err, message)
}

func TestLogExportRules(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, _ := newAuditTestDatabase(t, "sqlite", "")
	useLogExportDatabases(t, db, db, common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.Log{}, &model.QuotaData{}))
	now := time.Now().Unix()
	seedExportLogs(t, db, db, now)
	logSetting := operation_setting.GetLogSetting()
	previousSetting := *logSetting
	t.Cleanup(func() { *logSetting = previousSetting })
	recent := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-2*24*3600, now)
	tooLong := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-366*24*3600, now)

	t.Run("time range", func(t *testing.T) {
		rejected := callLogHandler(t, ExportAllLogs, 3, common.RoleAdminUser, tooLong)
		require.Len(t, rejected, 1)
		assert.Equal(t, false, rejected[0]["success"])
		assert.Equal(t, "The time range cannot exceed {{days}} days", rejected[0]["message_key"])
		assert.Equal(t, map[string]any{"days": float64(365)}, rejected[0]["message_params"])

		assert.Equal(t, false, callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, tooLong)[0]["success"])
		assert.Equal(t, false, callLogHandler(t, GetLogsSelfStat, 1, common.RoleCommonUser, tooLong)[0]["success"])
		assert.Equal(t, true, callLogHandler(t, GetUserLogs, 3, common.RoleAdminUser, tooLong)[0]["success"], "administrators search their own logs without a limit")

		// The dashboard follows the same range instead of its old one-month limit.
		fortyDays := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-40*24*3600, now)
		for _, handler := range []gin.HandlerFunc{GetUserQuotaDates, GetUserFlowQuotaDates} {
			assert.Equal(t, "The time range cannot exceed {{days}} days", callLogHandler(t, handler, 1, common.RoleCommonUser, tooLong)[0]["message_key"])
			assert.Equal(t, true, callLogHandler(t, handler, 1, common.RoleCommonUser, fortyDays)[0]["success"])
		}

		// Without a start, a user's search reaches back the whole range.
		listed := callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, "")[0]
		assert.Equal(t, true, listed["success"])
		assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])

		logSetting.MaxRangeDays = 400
		assert.Equal(t, true, callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, tooLong)[0]["success"])
		logSetting.MaxRangeDays = previousSetting.MaxRangeDays
	})

	t.Run("user export switch", func(t *testing.T) {
		logSetting.UserExportEnabled = false
		t.Cleanup(func() { logSetting.UserExportEnabled = previousSetting.UserExportEnabled })
		disabled := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent)
		require.Len(t, disabled, 1)
		assert.Equal(t, "Log export is disabled", disabled[0]["message_key"])
		assert.Equal(t, true, callLogHandler(t, ExportUserLogs, 3, common.RoleAdminUser, recent)[0]["success"], "administrators export their own logs even when users cannot")
	})

	t.Run("one export per user", func(t *testing.T) {
		release, ok, err := service.AcquireLogExportLock(1)
		require.NoError(t, err)
		require.True(t, ok)
		busy := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent)
		require.Len(t, busy, 1)
		assert.Equal(t, "Another log export is running. Try again after it finishes.", busy[0]["message_key"])
		other := callLogHandler(t, ExportUserLogs, 2, common.RoleCommonUser, recent)
		assert.Equal(t, true, other[len(other)-1]["success"], "other users are not blocked")
		release()
		assert.Len(t, callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent), 3)
	})
}

func TestAcquireLogExportLock(t *testing.T) {
	for _, useRedis := range []bool{false, true} {
		t.Run(fmt.Sprintf("redis=%v", useRedis), func(t *testing.T) {
			previousRedis, previousClient := common.RedisEnabled, common.RDB
			common.RedisEnabled = useRedis
			if useRedis {
				server := miniredis.RunT(t)
				common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr()})
				require.NoError(t, common.RDB.Ping(context.Background()).Err())
			}
			t.Cleanup(func() { common.RedisEnabled, common.RDB = previousRedis, previousClient })

			release, ok, err := service.AcquireLogExportLock(1)
			require.NoError(t, err)
			require.True(t, ok)
			_, ok, err = service.AcquireLogExportLock(1)
			require.NoError(t, err)
			assert.False(t, ok, "a second export of the same user must wait")
			releaseOther, ok, err := service.AcquireLogExportLock(2)
			require.NoError(t, err)
			assert.True(t, ok)
			releaseOther()
			release()
			releaseAgain, ok, err := service.AcquireLogExportLock(1)
			require.NoError(t, err)
			assert.True(t, ok, "a finished export frees the user")
			releaseAgain()
		})
	}
}
