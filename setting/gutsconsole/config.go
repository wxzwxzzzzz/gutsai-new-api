// Package gutsconsole holds the operator's dashboard-only settings.
// The public status response must not expose a QQ invite or group allowlist.
package gutsconsole

import (
	"regexp"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
)

const (
	QQKey          = "GutsQQGroup"
	MonitorKey     = "GutsGroupMonitor"
	DefaultQQ      = `{"enabled":false,"name":"","number":"","link":""}`
	DefaultMonitor = `{"enabled":true,"groups":[]}`
)

type QQGroup struct {
	Enabled bool   `json:"enabled"`
	Name    string `json:"name"`
	Number  string `json:"number"`
	Link    string `json:"link"`
}
type MonitorConfig struct {
	Enabled bool     `json:"enabled"`
	Groups  []string `json:"groups"`
}

var (
	qqInvite = regexp.MustCompile(`^https://qm\.qq\.com(?::443)?/(?:q/[A-Za-z0-9_-]+/?|cgi-bin/qm/qr\?k=[A-Za-z0-9_-]+)$`)
	qqNumber = regexp.MustCompile(`^[1-9][0-9]{3,11}$`)
	monitor  atomic.Pointer[MonitorConfig]
)

func singleLine(value string) bool {
	return strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }) < 0
}

// ParseQQ accepts only original, unambiguous invitation URL forms. Never fetch
// the target on the server or synthesize a link from a group number.
func ParseQQ(raw string) (QQGroup, error) {
	var fields map[string]any
	if len(raw) > 4096 || !utf8.ValidString(raw) || common.UnmarshalJsonStr(raw, &fields) != nil || len(fields) != 4 {
		return QQGroup{}, common.NewMessage("Invalid parameters")
	}
	enabled, ok1 := fields["enabled"].(bool)
	name, ok2 := fields["name"].(string)
	number, ok3 := fields["number"].(string)
	link, ok4 := fields["link"].(string)
	if !ok1 || !ok2 || !ok3 || !ok4 || !singleLine(name) || utf8.RuneCountInString(strings.TrimSpace(name)) > 20 ||
		(number != "" && !qqNumber.MatchString(number)) || (link != "" && !qqInvite.MatchString(link)) ||
		(enabled && number == "" && link == "") {
		return QQGroup{}, common.NewMessage("Invalid parameters")
	}
	return QQGroup{Enabled: enabled, Name: strings.TrimSpace(name), Number: number, Link: link}, nil
}

// Require an explicit array: nil or malformed input must never silently
// broaden a restricted view to "all available groups".
func ParseMonitor(raw string) (MonitorConfig, error) {
	var fields map[string]any
	if len(raw) > 65536 || !utf8.ValidString(raw) || common.UnmarshalJsonStr(raw, &fields) != nil || len(fields) != 2 {
		return MonitorConfig{}, common.NewMessage("Invalid parameters")
	}
	enabled, ok := fields["enabled"].(bool)
	list, valid := fields["groups"].([]any)
	if !ok || !valid || len(list) > 256 {
		return MonitorConfig{}, common.NewMessage("Invalid parameters")
	}
	groups := make([]string, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, v := range list {
		name, ok := v.(string)
		if !ok || name == "" || name == "auto" || strings.TrimSpace(name) != name || utf8.RuneCountInString(name) > 64 || !singleLine(name) || seen[name] {
			return MonitorConfig{}, common.NewMessage("Invalid parameters")
		}
		seen[name] = true
		groups = append(groups, name)
	}
	return MonitorConfig{Enabled: enabled, Groups: groups}, nil
}

// ApplyMonitor is called under the options write lock, after a successful
// commit or during refresh. A bad database value disables the view.
func ApplyMonitor(raw string) error {
	cfg, err := ParseMonitor(raw)
	monitor.Store(&cfg)
	return err
}

// ReadMonitor returns an immutable snapshot. Never mutate its allowlist.
func ReadMonitor() MonitorConfig {
	if view := monitor.Load(); view != nil {
		return *view
	}
	return MonitorConfig{Enabled: true}
}

func MonitorEnabled() bool { return ReadMonitor().Enabled }
