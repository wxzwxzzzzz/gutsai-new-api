// Package requestqueue provides process-local admission control for large HTTP requests.
package requestqueue

import (
	"slices"
	"strings"
	"unicode"

	"github.com/QuantumNous/new-api/common"
)

const OptionKey = "RequestQueueConfig"

// Config is persisted as a single option: never apply individual fields from
// different revisions. Groups are exact, authenticated names, not patterns.
type Config struct {
	Mode          string   `json:"mode"`
	Groups        []string `json:"groups"`
	ChannelIDs    []int    `json:"channel_ids"`
	MediumMiB     int      `json:"medium_mib"`
	LargeMiB      int      `json:"large_mib"`
	MaxConcurrent int      `json:"max_concurrent"`
	PerUser       int      `json:"per_user"`
	MaxWaiting    int      `json:"max_waiting"`
	WaitSeconds   int      `json:"wait_seconds"`
	MemoryGuard   bool     `json:"memory_guard"`
}

func DefaultConfig() Config {
	return Config{
		Mode: "off", Groups: []string{}, ChannelIDs: []int{},
		MediumMiB: 8, LargeMiB: 64, MaxConcurrent: 2, PerUser: 1,
		MaxWaiting: 10, WaitSeconds: 60, MemoryGuard: true,
	}
}

func (c Config) Equal(other Config) bool {
	return c.Mode == other.Mode && c.MediumMiB == other.MediumMiB && c.LargeMiB == other.LargeMiB &&
		c.MaxConcurrent == other.MaxConcurrent && c.PerUser == other.PerUser &&
		c.MaxWaiting == other.MaxWaiting && c.WaitSeconds == other.WaitSeconds && c.MemoryGuard == other.MemoryGuard &&
		slices.Equal(c.Groups, other.Groups) && slices.Equal(c.ChannelIDs, other.ChannelIDs)
}

func ParseConfig(value string) (Config, error) {
	var c Config
	var fields map[string]common.RawMessage
	invalid := common.NewMessage("Invalid parameters")
	if len(value) > 16384 || common.UnmarshalJsonStr(value, &fields) != nil || len(fields) != 10 {
		return Config{}, invalid
	}
	for _, k := range []string{
		"mode", "groups", "channel_ids", "medium_mib", "large_mib",
		"max_concurrent", "per_user", "max_waiting", "wait_seconds", "memory_guard",
	} {
		if len(fields[k]) == 0 || string(fields[k]) == "null" {
			return Config{}, invalid
		}
	}
	if common.UnmarshalJsonStr(value, &c) != nil || (c.Mode != "off" && c.Mode != "observe" && c.Mode != "enforce") ||
		c.MediumMiB < 1 || c.LargeMiB <= c.MediumMiB || c.LargeMiB > 1024 ||
		c.MaxConcurrent < 1 || c.MaxConcurrent > 32 || c.PerUser < 1 || c.PerUser > c.MaxConcurrent ||
		c.MaxWaiting < 1 || c.MaxWaiting > 200 || c.WaitSeconds < 1 || c.WaitSeconds > 120 ||
		len(c.Groups) > 64 || len(c.ChannelIDs) > 64 ||
		(c.Mode != "off" && (len(c.Groups) == 0 || len(c.ChannelIDs) == 0)) {
		return Config{}, invalid
	}
	for i, group := range c.Groups {
		if strings.TrimSpace(group) != group || group == "" || len(group) > 192 || strings.EqualFold(group, "auto") ||
			strings.ContainsAny(group, "*,") || strings.IndexFunc(group, unicode.IsControl) >= 0 || slices.Contains(c.Groups[:i], group) {
			return Config{}, invalid
		}
	}
	for i, id := range c.ChannelIDs {
		if id <= 0 || id > 2147483647 || slices.Contains(c.ChannelIDs[:i], id) {
			return Config{}, invalid
		}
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
