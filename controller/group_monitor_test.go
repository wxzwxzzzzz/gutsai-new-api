package controller

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/gutsconsole"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func groupMonitorRequest(t *testing.T, group string, role int, session string, status int) perfmetrics.GroupMonitorResult {
	t.Helper()
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/user/group-monitor?group=private&model=secret&role=100&admin=true", nil)
	c.Set("id", 42)
	c.Set("role", role)
	c.Set("session_id", session)
	c.Set("auth_version", int64(1))
	c.Set("session_version", int64(1))
	common.SetContextKey(c, constant.ContextKeyUserGroup, group)
	GetGroupMonitor(c)
	require.Equal(t, status, recorder.Code, recorder.Body.String())
	assert.Equal(t, "no-store", recorder.Header().Get("Cache-Control"))
	var result struct {
		Success bool                           `json:"success"`
		Data    perfmetrics.GroupMonitorResult `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &result))
	require.Equal(t, status == http.StatusOK, result.Success)
	if role < common.RoleAdminUser {
		assert.NotContains(t, recorder.Body.String(), "sample_count")
	}
	for _, hidden := range []string{"channel_id", "private-channel", "channel-key", "node-name", "address", "hidden-model", "disabled-channel", "disabled-ability", "missing-channel", "raw_error", "SELECT ", "sqlite error"} {
		assert.NotContains(t, recorder.Body.String(), hidden)
	}
	return result.Data
}

func TestGroupMonitorSessionAndVisibility(t *testing.T) {
	groupMonitorRequest(t, "extra", common.RoleRootUser, "", http.StatusForbidden)
	groupMonitorRequest(t, "extra", common.RoleGuestUser, "session", http.StatusForbidden)

	oldDB, oldNode := model.DB, common.NodeName
	common.NodeName = "node-name"
	oldGroups := setting.UserUsableGroups2JSONString()
	oldRatios := ratio_setting.GroupRatio2JSONString()
	oldEnabled := config.GlobalConfig.ExportAllConfigs()["perf_metrics_setting.enabled"]
	t.Cleanup(func() {
		model.DB, common.NodeName = oldDB, oldNode
		perfmetrics.ResetGroupMonitor()
		require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(oldGroups))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(oldRatios))
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": oldEnabled}))
	})

	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db, _ := newAuditTestDatabase(t, dialect.kind, os.Getenv(dialect.env))
			model.DB = db
			if dialect.kind == "sqlite" {
				conn, err := db.DB()
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, conn.Close()) })
			}
			require.NoError(t, db.AutoMigrate(&model.SystemInstance{}, &model.Channel{}, &model.Ability{}, &model.Model{}))
			require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"perf_metrics_setting.enabled": "true"}))
			require.NoError(t, gutsconsole.ApplyMonitor(`{"enabled":true,"groups":["private","extra","default","no-ratio"]}`))
			require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"main","no-ratio":"unused","operator-hidden":"hidden","auto":"auto"}`))
			require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"extra":1,"private":2,"operator-hidden":1,"auto":1}`))
			require.NoError(t, db.Create(&[]model.Channel{
				{Id: 1, Name: "private-channel", Key: "channel-key", Status: common.ChannelStatusEnabled},
				{Id: 2, Key: "channel-key", Status: common.ChannelStatusManuallyDisabled},
				{Id: 3, Key: "channel-key", Status: common.ChannelStatusEnabled},
			}).Error)
			require.NoError(t, db.Create(&[]model.Ability{
				{Group: "default", Model: "active", ChannelId: 1, Enabled: true},
				{Group: "default", Model: "active", ChannelId: 3, Enabled: true},
				{Group: "default", Model: "disabled-channel", ChannelId: 2, Enabled: true},
				{Group: "default", Model: "disabled-ability", ChannelId: 1, Enabled: false},
				{Group: "default", Model: "missing-channel", ChannelId: 99, Enabled: true},
				{Group: "default", Model: "hidden-model", ChannelId: 1, Enabled: true},
				{Group: "default", Model: "hidden-override", ChannelId: 1, Enabled: true},
				{Group: "private", Model: "secret", ChannelId: 1, Enabled: true},
				{Group: "no-ratio", Model: "unroutable", ChannelId: 1, Enabled: true},
				{Group: "operator-hidden", Model: "extra-model", ChannelId: 1, Enabled: true},
				{Group: "auto", Model: "secret", ChannelId: 1, Enabled: true},
				{Group: "extra", Model: "custom", ChannelId: 1, Enabled: true},
			}).Error)
			prefix := model.Model{ModelName: "hidden-", NameRule: model.NameRulePrefix}
			require.NoError(t, db.Create(&prefix).Error)
			require.NoError(t, db.Model(&prefix).Update("status", 0).Error)
			require.NoError(t, db.Create(&model.Model{ModelName: "hidden-override", Status: 1}).Error)
			now := time.Now().Unix()
			require.NoError(t, model.UpsertSystemInstance("node-name", nil, now, now))
			require.NoError(t, model.UpsertSystemInstance("stale", nil, now-300, now-300))

			admin := groupMonitorRequest(t, "extra", common.RoleAdminUser, "session", http.StatusOK)
			require.Len(t, admin.Groups, 3)
			assert.Equal(t, "private", admin.Groups[0].Group)
			assert.Equal(t, "secret", admin.Groups[0].Models[0].Model)
			assert.Equal(t, new(int64(0)), admin.Groups[0].SampleCount)
			assert.Equal(t, new(int64(0)), admin.Groups[0].Series[59].SampleCount)
			assert.Equal(t, new(int64(0)), admin.Groups[0].Models[0].SampleCount)

			user := groupMonitorRequest(t, "extra", common.RoleCommonUser, "session", http.StatusOK)
			require.True(t, user.Enabled && user.Collecting)
			require.Len(t, user.Groups, 2)
			assert.Equal(t, "extra", user.Groups[0].Group)
			assert.Equal(t, "default", user.Groups[1].Group)
			require.Len(t, user.Groups[1].Models, 2)
			assert.Equal(t, "active", user.Groups[1].Models[0].Model)
			assert.Equal(t, "hidden-override", user.Groups[1].Models[1].Model)

			require.NoError(t, db.Model(&model.Ability{}).Where("model = ?", "active").Update("enabled", false).Error)
			updated := groupMonitorRequest(t, "extra", common.RoleCommonUser, "session", http.StatusOK)
			require.Len(t, updated.Groups[1].Models, 1)
			assert.Equal(t, "hidden-override", updated.Groups[1].Models[0].Model)
			require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{}`))
			denied := groupMonitorRequest(t, "unlisted", common.RoleCommonUser, "session", http.StatusOK)
			assert.Equal(t, []perfmetrics.MonitorGroup{}, denied.Groups)

			require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor))
			all := groupMonitorRequest(t, "extra", common.RoleRootUser, "session", http.StatusOK)
			require.Len(t, all.Groups, 4)
			assert.Equal(t, "operator-hidden", all.Groups[2].Group)
			require.NoError(t, model.UpsertSystemInstance("second", nil, now, now))
			multiple := groupMonitorRequest(t, "extra", common.RoleRootUser, "session", http.StatusOK)
			assert.True(t, multiple.Enabled)
			assert.False(t, multiple.Collecting)
			assert.Empty(t, multiple.Groups)

			require.NoError(t, db.Migrator().DropTable(&model.SystemInstance{}))
			groupMonitorRequest(t, "extra", common.RoleCommonUser, "session", http.StatusInternalServerError)
			require.NoError(t, gutsconsole.ApplyMonitor(`{"enabled":false,"groups":[]}`))
			disabled := groupMonitorRequest(t, "extra", common.RoleRootUser, "session", http.StatusOK)
			assert.False(t, disabled.Enabled)
			assert.False(t, disabled.Collecting)
			assert.Equal(t, []perfmetrics.MonitorGroup{}, disabled.Groups)
		})
	}
}
