package middleware

import (
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/pkg/requestqueue"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
)

// ModelAdmission is mounted only on model execution and submission routes.
// Authenticate first, but do not even read a gzip header until a slot is held.
// One permit covers all retries and stays held through the final stream write.
func ModelAdmission() gin.HandlerFunc {
	return modelAdmission(false)
}

// ModelEventAdmission counts a single WebSocket turn, not an idle connection.
// The frame is already in memory. It must not populate HTTP body storage: the
// event handler replaces the envelope with its actual relay payload.
func ModelEventAdmission() gin.HandlerFunc {
	return modelAdmission(true)
}

func modelAdmission(event bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		s := requestqueue.Default
		cfg := s.Config()
		if cfg.Mode == "off" {
			if event || prepareRequestBody(c) {
				c.Next()
			}
			return
		}
		userID, tokenID := c.GetInt("id"), c.GetInt("token_id")
		identity, dashboard := GetAuthIdentity(c)
		if userID <= 0 || (tokenID <= 0 && !dashboard) {
			abortWithOpenAiMessage(c, http.StatusUnauthorized, i18n.T(c, i18n.MsgTokenInvalid))
			return
		}
		group := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
		userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
		userLimit := common.GetContextKeyInt(c, constant.ContextKeyUserRequestQueueConcurrency)
		ctx := c.Request.Context()
		length := c.Request.ContentLength
		encoded := c.GetHeader("Content-Encoding") != "" || len(c.Request.TransferEncoding) > 0
		class := cfg.Classify(length, encoded)
		maxBytes := maxRequestBytes()
		if cfg.Mode == "enforce" && length > maxBytes {
			closeUnreadUpload(c)
			abortWithOpenAiMessage(c, http.StatusRequestEntityTooLarge, i18n.T(c, i18n.MsgQueueTooLarge), types.ErrorCodeInvalidRequest)
			return
		}
		reserved := length
		if class == "unknown" {
			reserved = maxBytes
		}
		permit, err := s.AcquireIfCurrent(ctx, userID, userLimit, class, reserved, cfg)
		if err != nil {
			rejectQueueRequest(c, err)
			return
		}
		defer permit.Release()
		if ctx.Err() != nil {
			c.AbortWithStatus(499)
			return
		}
		info := &requestqueue.Observation{Mode: cfg.Mode, Class: class}
		if length >= 0 {
			info.DeclaredBytes = &length
		}
		if cfg.Mode == "enforce" {
			wait := permit.Wait.Milliseconds()
			if permit.Wait > 0 {
				wait = max(wait, 1)
			}
			info.WaitMS = &wait
		}
		proceed := func(c *gin.Context) {
			if ctx.Err() != nil {
				c.AbortWithStatus(499)
				return
			}
			if event {
				info.BodyBytes = info.DeclaredBytes
			} else if !prepareAdmittedBody(c, info, maxBytes) {
				return
			} else if class == "unknown" && info.BodyBytes != nil && c.GetHeader("Content-Encoding") == "" {
				// Unsupported encodings keep their full reservation.
				permit.ConfirmDecodedSize(*info.BodyBytes, cfg)
			}
			c.Set(requestqueue.LogKey, info)
			c.Next()
		}
		if permit.Wait == 0 {
			proceed(c)
			return
		}
		// Reauthenticate before reading any queued upload. Never repeat the
		// rate limiter or let a changed credential use another identity's slot.
		revalidated := func(c *gin.Context) {
			if c.GetInt("id") != userID || c.GetInt("token_id") != tokenID ||
				common.GetContextKeyString(c, constant.ContextKeyUsingGroup) != group ||
				common.GetContextKeyString(c, constant.ContextKeyUserGroup) != userGroup {
				abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgTokenInvalid))
				return
			}
			if cfg != s.Config() || !permit.WithinUserLimit(common.GetContextKeyInt(c, constant.ContextKeyUserRequestQueueConcurrency)) {
				rejectQueueRequest(c, requestqueue.ErrReconfigured)
				return
			}
			if overload := checkSystemPerformance(); overload != nil {
				rejectQueueRequest(c, requestqueue.ErrFull)
				return
			}
			proceed(c)
		}
		if tokenID > 0 {
			tokenAuthThen(revalidated)(c)
			return
		}
		// The playground uses a login session or a dashboard access token.
		// Do not reuse a per-request PAT lookup made before the wait.
		c.Set(accessTokenLookupContextKey, nil)
		dashboardAuthThen(c, common.RoleCommonUser, func(c *gin.Context) {
			if current, ok := GetAuthIdentity(c); !ok || current != identity {
				abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgTokenInvalid))
				return
			}
			revalidated(c)
		})
	}
}

// Use the existing body cache exactly once. Both the route dispatcher and
// retries reuse this storage; no request data is retained by the scheduler.
func prepareAdmittedBody(c *gin.Context, info *requestqueue.Observation, maxBytes int64) bool {
	if c.Request.Method == http.MethodGet || c.Request.Body == nil {
		return true
	}
	if info.Mode == "enforce" {
		// Include gzip header reads, but never apply the upload deadline to SSE.
		rc := http.NewResponseController(c.Writer)
		if rc.SetReadDeadline(time.Now().Add(2*time.Minute)) == nil {
			defer rc.SetReadDeadline(time.Time{})
		}
	}
	if info.Mode == "enforce" && c.GetHeader("Content-Encoding") != "" {
		// Bound the wire size in addition to the decoder's output limit.
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
	}
	if !prepareRequestBody(c) {
		return false
	}
	storage, err := common.GetBodyStorage(c)
	if c.Request.Context().Err() != nil {
		c.AbortWithStatus(499)
		return false
	}
	if err != nil {
		// Reject a compressed or chunked upload that exceeded its decoded
		// limit even if a downstream handler would not consult the body cache.
		if info.Mode == "enforce" && common.IsRequestBodyTooLargeError(err) {
			closeUnreadUpload(c)
			abortWithOpenAiMessage(c, http.StatusRequestEntityTooLarge, i18n.T(c, i18n.MsgQueueTooLarge), types.ErrorCodeInvalidRequest)
			return false
		}
		// Preserve the original route's error format for other cached read failures.
		return true
	}
	size := storage.Size()
	info.BodyBytes = &size
	c.Request.Body = io.NopCloser(storage)
	return true
}

func closeUnreadUpload(c *gin.Context) {
	if c.Request.ProtoMajor == 1 {
		c.Header("Connection", "close")
	}
}

func rejectQueueRequest(c *gin.Context, err error) {
	closeUnreadUpload(c)
	if c.Request.Context().Err() != nil {
		c.AbortWithStatus(499)
		return
	}
	code, status, key := "request_queue_busy", http.StatusServiceUnavailable, i18n.MsgQueueBusy
	switch {
	case errors.Is(err, requestqueue.ErrUserFull):
		code, status, key = "request_queue_user_full", http.StatusTooManyRequests, i18n.MsgQueueUserFull
	case errors.Is(err, requestqueue.ErrTimeout):
		code, key = "request_queue_timeout", i18n.MsgQueueTimeout
	case errors.Is(err, requestqueue.ErrReconfigured):
		code = "request_queue_changed"
	}
	c.Header("Retry-After", "2")
	abortWithOpenAiMessage(c, status, i18n.T(c, key), types.ErrorCode(code))
}
