package middleware

import (
	"errors"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/requestqueue"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

const (
	responsesPath      = "/v1/responses"
	deferredDecoderKey = "responses_defer_decoder"
	encodedBodyKey     = "responses_encoded_body"
)

// ResponsesAdmission runs after auth and rate limiting, before the plugin
// dispatcher first materializes the body, channel selection or pre-consumption.
func ResponsesAdmission() gin.HandlerFunc {
	s := requestqueue.Default
	return func(c *gin.Context) {
		cfg := s.Config()
		if cfg.Mode == "off" || c.Request.Method != http.MethodPost || c.FullPath() != responsesPath {
			resumeResponses(c)
			return
		}
		group := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
		userID, tokenID := c.GetInt("id"), c.GetInt("token_id")
		// A group must be explicitly dedicated. Never make a route decision from
		// a caller-supplied group, an automatic fallback pool, or a pinned channel.
		if userID <= 0 || tokenID <= 0 || group == "auto" || !slices.Contains(cfg.Groups, group) {
			s.Bypass()
			resumeResponses(c)
			return
		}
		if _, pinned, _ := service.GetChannelConstraints(c).ResolvedPin(); pinned {
			s.Bypass()
			resumeResponses(c)
			return
		}
		ctx := c.Request.Context()
		allowed, lookupErr := model.RequestQueueGroupEligible(ctx, group, cfg.ChannelIDs)
		if !allowed || lookupErr != nil {
			// Don't block unrelated traffic just because exclusivity could not be proved.
			s.Bypass()
			resumeResponses(c)
			return
		}
		length := c.Request.ContentLength
		encoded := c.GetBool(encodedBodyKey) || c.GetHeader("Content-Encoding") != "" || len(c.Request.TransferEncoding) > 0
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
		permit, err := s.AcquireIfCurrent(ctx, userID, class, reserved, cfg)
		if err != nil {
			// A concurrent save must not turn passive telemetry or the fast path
			// into a rejection. These requests were never in a waiting lane.
			if errors.Is(err, requestqueue.ErrReconfigured) && (cfg.Mode == "observe" || class == "normal") {
				resumeResponses(c)
				return
			}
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
			if !prepareAdmittedBody(c, info, maxBytes) {
				return
			}
			c.Set(requestqueue.LogKey, info)
			c.Next()
		}
		if permit.Wait == 0 {
			proceed(c)
			return
		}
		// Credentials, group assignments and routing can change during a wait.
		// Don't re-run the rate limiter, bill the wait or allow a changed identity.
		tokenAuthThen(func(c *gin.Context) {
			if c.GetInt("id") != userID || c.GetInt("token_id") != tokenID ||
				common.GetContextKeyString(c, constant.ContextKeyUsingGroup) != group {
				abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgTokenInvalid))
				return
			}
			stillEligible, err := model.RequestQueueGroupEligible(ctx, group, cfg.ChannelIDs)
			if err != nil || !stillEligible || !cfg.Equal(s.Config()) {
				rejectQueueRequest(c, requestqueue.ErrReconfigured)
				return
			}
			if overload := checkSystemPerformance(); overload != nil {
				rejectQueueRequest(c, requestqueue.ErrFull)
				return
			}
			proceed(c)
		})(c)
	}
}

func resumeResponses(c *gin.Context) {
	if !c.GetBool(deferredDecoderKey) || prepareRequestBody(c) {
		c.Next()
	}
}

// Use the existing body cache exactly once. Both the route dispatcher and
// retries reuse this storage; no request data is retained by the scheduler.
func prepareAdmittedBody(c *gin.Context, info *requestqueue.Observation, maxBytes int64) bool {
	if info.Mode == "enforce" && info.Class != "normal" {
		// Include gzip header reads, but never apply the upload deadline to SSE.
		rc := http.NewResponseController(c.Writer)
		if rc.SetReadDeadline(time.Now().Add(2*time.Minute)) == nil {
			defer rc.SetReadDeadline(time.Time{})
		}
	}
	if c.GetBool(deferredDecoderKey) {
		if c.GetHeader("Content-Encoding") != "" {
			// Bound the wire size in addition to the decoder's output limit.
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
		}
		if !prepareRequestBody(c) {
			return false
		}
	}
	storage, err := common.GetBodyStorage(c)
	if c.Request.Context().Err() != nil {
		c.AbortWithStatus(499)
		return false
	}
	if err != nil {
		// GetBodyStorage also caches read failures. Leave the original error
		// handling to the route, including its 413 response for oversized data.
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
