package controller

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/gutsconsole"
	"github.com/gin-gonic/gin"
)

// GetConsoleFeatures serves only the signed-in console. Inactive settings,
// private drafts and the monitor's allowlist stay on the server.
func GetConsoleFeatures(c *gin.Context) {
	setAuthNoStore(c)
	if _, ok := requireBrowserSession(c); !ok {
		return
	}
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[gutsconsole.QQKey]
	common.OptionMapRWMutex.RUnlock()
	data := gin.H{"monitor_enabled": gutsconsole.MonitorEnabled(), "qq_group": nil}
	if group, err := gutsconsole.ParseQQ(raw); err == nil && group.Enabled {
		data["qq_group"] = gin.H{"name": group.Name, "number": group.Number, "link": group.Link}
	}
	common.ApiSuccess(c, data)
}
