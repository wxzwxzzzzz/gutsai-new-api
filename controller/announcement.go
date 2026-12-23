package controller

import (
	"errors"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func GetPendingAnnouncements(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Not logged in"))
		return
	}
	items, err := model.GetPendingAnnouncements(userID)
	if err != nil {
		common.ApiErrorT(c, "Failed to load announcements")
		return
	}
	common.ApiSuccess(c, gin.H{"items": items})
}

func AcknowledgeAnnouncements(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Not logged in"))
		return
	}
	var request struct {
		Versions []string `json:"versions"`
	}
	// The complete list has at most 100 entries plus the single Notice.
	if err := common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10), &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if err := model.AcknowledgeAnnouncements(userID, request.Versions); err != nil {
		if errors.Is(err, model.ErrInvalidAnnouncementVersions) {
			common.ApiError(c, err)
		} else {
			common.ApiErrorT(c, "Failed to acknowledge announcements. Please try again.")
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}
