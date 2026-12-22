// Package requestqueue provides process-local admission control for model requests.
package requestqueue

import "github.com/QuantumNous/new-api/common"

const OptionKey = "RequestQueueConfig"

const (
	maxGlobalConcurrency  = 1024
	maxPerUserConcurrency = 32
)

// Config is persisted as a single option: never apply individual fields from
// different revisions. Both concurrency limits are shared across all sizes.
type Config struct {
	Mode          string `json:"mode"`
	MediumMiB     int    `json:"medium_mib"`
	LargeMiB      int    `json:"large_mib"`
	MaxConcurrent int    `json:"max_concurrent"`
	PerUser       int    `json:"per_user"`
	MaxWaiting    int    `json:"max_waiting"`
	WaitSeconds   int    `json:"wait_seconds"`
	MemoryGuard   bool   `json:"memory_guard"`
}

func DefaultConfig() Config {
	return Config{
		Mode:      "off",
		MediumMiB: 8, LargeMiB: 64, MaxConcurrent: 2, PerUser: 1,
		MaxWaiting: 10, WaitSeconds: 60, MemoryGuard: true,
	}
}

func ParseConfig(value string) (Config, error) {
	var c Config
	var fields map[string]common.RawMessage
	invalid := common.NewMessage("Invalid parameters")
	if len(value) > 16384 || common.UnmarshalJsonStr(value, &fields) != nil {
		return Config{}, invalid
	}
	// An earlier release stored two routing filters. Read that complete shape
	// for upgrades, but never let a stale allowlist exempt any model request.
	if len(fields) == 10 {
		var legacy struct {
			Groups     []string `json:"groups"`
			ChannelIDs []int    `json:"channel_ids"`
		}
		if common.UnmarshalJsonStr(value, &legacy) != nil || legacy.Groups == nil || legacy.ChannelIDs == nil {
			return Config{}, invalid
		}
		delete(fields, "groups")
		delete(fields, "channel_ids")
	}
	if len(fields) != 8 {
		return Config{}, invalid
	}
	for _, k := range []string{
		"mode", "medium_mib", "large_mib",
		"max_concurrent", "per_user", "max_waiting", "wait_seconds", "memory_guard",
	} {
		if len(fields[k]) == 0 || string(fields[k]) == "null" {
			return Config{}, invalid
		}
	}
	if common.UnmarshalJsonStr(value, &c) != nil || (c.Mode != "off" && c.Mode != "observe" && c.Mode != "enforce") ||
		c.MediumMiB < 1 || c.LargeMiB <= c.MediumMiB || c.LargeMiB > 1024 ||
		c.MaxConcurrent < 1 || c.MaxConcurrent > maxGlobalConcurrency ||
		c.PerUser < 1 || c.PerUser > min(c.MaxConcurrent, maxPerUserConcurrency) ||
		c.MaxWaiting < 1 || c.MaxWaiting > 200 || c.WaitSeconds < 1 || c.WaitSeconds > 120 {
		return Config{}, invalid
	}
	return c, nil
}

// Classify uses only information available before consuming the upload.
func (c Config) Classify(length int64, encoded bool) string {
	switch {
	case encoded || length < 0:
		return "unknown"
	case length >= int64(c.LargeMiB)<<20:
		return "large"
	case length >= int64(c.MediumMiB)<<20:
		return "medium"
	default:
		return "normal"
	}
}

var Default = New(DefaultConfig())

const LogKey = "request_queue_observation"

// Observation has no references to the submitted body, keys, or client headers.
type Observation struct {
	Mode          string `json:"mode"`
	Class         string `json:"class"`
	DeclaredBytes *int64 `json:"declared_bytes,omitempty"`
	BodyBytes     *int64 `json:"body_bytes,omitempty"`
	WaitMS        *int64 `json:"wait_ms,omitempty"`
}

type Snapshot struct {
	Config Config `json:"config"`
	Stats  Stats  `json:"stats"`
}
