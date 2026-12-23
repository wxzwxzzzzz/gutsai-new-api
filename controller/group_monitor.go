package controller

import (
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
	"golang.org/x/sync/singleflight"
)

func GetGroupMonitor(c *gin.Context) {
	setAuthNoStore(c)
	identity, ok := requireBrowserSession(c)
	if !ok {
		return
	}
	role := c.GetInt("role")
	if identity.UserID != c.GetInt("id") || role < common.RoleCommonUser || !common.IsValidateRole(role) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	admin := role >= common.RoleAdminUser
	visible := make(map[string][]string)
	singleInstance := true
	if perfmetrics.GroupMonitorCollecting() {
		// Coalesce simultaneous refreshes of the non-personal catalog only.
		// Never cache permissions, a previous route grant or a completed response.
		value, err, _ := monitorCatalogReads.Do("live", loadMonitorCatalog)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
			return
		}
		catalog := value.(monitorCatalog)
		singleInstance = catalog.singleInstance
		userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
		usable := service.GetUserUsableGroups(userGroup)
		for group, models := range catalog.models {
			if _, ok := usable[group]; !admin && (!ok || userGroup == "") {
				continue
			}
			if ratio_setting.ContainsGroupRatio(group) {
				visible[group] = models
			}
		}
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data":    perfmetrics.QueryGroupMonitor(visible, admin, singleInstance),
	})
}

var monitorCatalogReads singleflight.Group

type monitorCatalog struct {
	singleInstance bool
	models         map[string][]string
}

func loadMonitorCatalog() (any, error) {
	// Never describe a single process's samples as a site-wide result if
	// another active instance is known. Heartbeats are read only on the GET.
	instances, err := model.ListSystemInstances()
	if err != nil {
		return nil, err
	}
	cutoff := time.Now().Unix() - model.SystemInstanceStaleAfterSeconds
	local := common.GetNodeIdentity().Name
	active := 0
	for _, instance := range instances {
		if instance.LastSeenAt < cutoff {
			continue
		}
		active++
		if active > 1 || (local != "" && instance.NodeName != local) {
			return monitorCatalog{}, nil
		}
	}

	// Both the ability and its channel must be enabled. Use the same exact
	// and wildcard metadata precedence as the public model catalog.
	connections, err := model.GetModelConnections()
	if err != nil {
		return nil, err
	}
	rows := make(map[string]*model.Model)
	for _, route := range connections {
		if route.Model != "" && route.Group != "" && route.Group != "auto" && rows[route.Model] == nil {
			rows[route.Model] = &model.Model{ModelName: route.Model}
		}
	}
	if err := model.FillModelSquareStates(slices.Collect(maps.Values(rows)), nil, connections); err != nil {
		return nil, err
	}
	byGroup := make(map[string]map[string]struct{})
	for _, route := range connections {
		row := rows[route.Model]
		if row == nil || row.SquareState != model.ModelSquareVisible || route.Group == "" || route.Group == "auto" {
			continue
		}
		if byGroup[route.Group] == nil {
			byGroup[route.Group] = make(map[string]struct{})
		}
		byGroup[route.Group][route.Model] = struct{}{}
	}
	catalog := monitorCatalog{singleInstance: true, models: make(map[string][]string, len(byGroup))}
	for group, names := range byGroup {
		catalog.models[group] = slices.Sorted(maps.Keys(names))
	}
	return catalog, nil
}
