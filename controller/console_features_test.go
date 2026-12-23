package controller

import (
	"net/http"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/gutsconsole"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestConsoleFeaturesArePrivateAndFailClosed(t *testing.T) {
	db := setupNoticeBE(t)
	t.Cleanup(func() { require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor)) })
	require.NoError(t, gutsconsole.ApplyMonitor(gutsconsole.DefaultMonitor))
	c, w := newAuthenticatedContext(t, http.MethodGet, "/api/user/console-features", nil, 37)
	GetConsoleFeatures(c)
	require.Equal(t, http.StatusForbidden, w.Code)
	read := func() string {
		c, w := newAuthenticatedContext(t, http.MethodGet, "/api/user/console-features", nil, 37)
		c.Set("session_id", "fixture")
		c.Set("auth_version", int64(1))
		c.Set("session_version", int64(1))
		GetConsoleFeatures(c)
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		return string(decodeAPIResponse(t, w).Data)
	}
	empty := `{"monitor_enabled":true,"qq_group":null}`
	assert.JSONEq(t, empty, read())
	require.NoError(t, model.UpdateOption(gutsconsole.QQKey, `{"enabled":false,"name":"draft","number":"12345678","link":""}`))
	assert.JSONEq(t, empty, read())
	const active = `{"enabled":true,"name":" 技术交流 ","number":"12345678","link":"https://qm.qq.com/q/local_TEST-1"}`
	require.NoError(t, model.UpdateOption(gutsconsole.QQKey, active))
	require.NoError(t, model.UpdateOption(gutsconsole.MonitorKey, `{"enabled":true,"groups":["first","internal"]}`))
	expected := `{"monitor_enabled":true,"qq_group":{"name":"技术交流","number":"12345678","link":"https://qm.qq.com/q/local_TEST-1"}}`
	assert.JSONEq(t, expected, read())
	assert.Equal(t, []string{"first", "internal"}, gutsconsole.ReadMonitor().Groups)
	for _, value := range []string{
		"null", "{}", `{"enabled":true,"number":"","name":"","link":""}`,
		strings.Replace(active, "12345678", "0133", 1), strings.Replace(active, "技术交流", strings.Repeat("号", 21), 1),
		strings.Replace(active, "技术交流", `x\nq`, 1),
		strings.Replace(active, "qm.qq.com", "example.invalid", 1),
		strings.Replace(active, "qm.qq.com", "qm.qq.com.example.invalid", 1),
		strings.Replace(active, "qm.qq.com", "user@qm.qq.com", 1),
		strings.Replace(active, "qm.qq.com", "qm.qq.com:8080", 1),
		strings.Replace(active, "https:", "http:", 1), strings.Replace(active, "/q/", "/other/", 1),
		strings.Replace(active, "/q/", "/q/../q/", 1), strings.Replace(active, "-1", "-1?target=other", 1),
	} {
		assert.Error(t, model.UpdateOption(gutsconsole.QQKey, value))
	}
	for _, value := range []string{
		"null", `{"enabled":true}`, `{"enabled":"true","groups":[]}`, `{"enabled":true,"groups":null}`,
		`{"enabled":true,"groups":["auto"]}`, `{"enabled":true,"groups":["first","first"]}`,
		`{"enabled":true,"groups":["   "]}`, `{"enabled":true,"groups":[5]}`,
		`{"enabled":true,"groups":["` + strings.Repeat("g", 65) + `"]}`,
	} {
		assert.Error(t, model.UpdateOption(gutsconsole.MonitorKey, value))
	}
	require.Error(t, model.UpdateOption("gutsgroupmonitor ", gutsconsole.DefaultMonitor))
	assert.JSONEq(t, expected, read())
	for _, invite := range []string{"https://qm.qq.com/cgi-bin/qm/qr?k=x-y_Z", "https://qm.qq.com:443/q/preview/", ""} {
		_, err := gutsconsole.ParseQQ(strings.Replace(active, "https://qm.qq.com/q/local_TEST-1", invite, 1))
		require.NoError(t, err)
	}
	require.NoError(t, model.UpdateOption(gutsconsole.MonitorKey, `{"enabled":false,"groups":[]}`))
	assert.False(t, gutsconsole.MonitorEnabled())
	require.NoError(t, model.UpdateOption(gutsconsole.QQKey, gutsconsole.DefaultQQ))
	assert.JSONEq(t, `{"monitor_enabled":false,"qq_group":null}`, read())
	require.NoError(t, db.Migrator().DropTable(&model.Option{}))
	assert.Error(t, model.UpdateOption(gutsconsole.MonitorKey, gutsconsole.DefaultMonitor))
	assert.Error(t, model.UpdateOption(gutsconsole.QQKey, active))
	assert.JSONEq(t, `{"monitor_enabled":false,"qq_group":null}`, read())
	assert.Error(t, gutsconsole.ApplyMonitor(`{"enabled":true,"groups":null}`))
	assert.False(t, gutsconsole.MonitorEnabled())
}
