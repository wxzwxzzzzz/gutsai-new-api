package model

import (
	"encoding/hex"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	noticeOption               = "Notice"
	announcementListOption     = "console_setting.announcements"
	announcementEnabledOption  = "console_setting.announcements_enabled"
	announcementPublicationKey = "AnnouncementPublicationSecret"
)

var announcementOptionMu sync.RWMutex

// AnnouncementReceipt persists only the account-scoped version and its first acknowledgment.
type AnnouncementReceipt struct {
	UserID         int    `gorm:"primaryKey;autoIncrement:false"`
	Version        string `gorm:"type:varchar(64);primaryKey"`
	AcknowledgedAt int64  `gorm:"not null"`
}

type PendingAnnouncement struct {
	Version     string    `json:"version"`
	Source      string    `json:"source"`
	Content     string    `json:"content"`
	Extra       string    `json:"extra,omitempty"`
	Type        string    `json:"type,omitempty"`
	PublishDate time.Time `json:"publishDate"`
}

// Only current publication secrets are kept. The digests prevent a rollback or
// an out-of-band edit from attaching these versions to unrelated content.
type announcementPublications struct {
	Notice       string            `json:"notice,omitempty"`
	NoticeDate   time.Time         `json:"noticeDate,omitzero"`
	NoticeDigest string            `json:"noticeDigest,omitempty"`
	List         map[string]string `json:"list,omitempty"`
	ListDigest   string            `json:"listDigest,omitempty"`
}

type announcementOptions struct {
	notice, list string
	enabled      bool
	publications announcementPublications
}

func isAnnouncementOption(key string) bool {
	return key == noticeOption || key == announcementListOption || key == announcementEnabledOption
}

func isAnnouncementPublicationKey(key string) bool {
	return strings.EqualFold(strings.TrimSpace(key), announcementPublicationKey)
}

func announcementDigest(value string) string {
	return hex.EncodeToString(common.Sha256Raw([]byte(value)))
}

// Read the original options and the corresponding versions in one snapshot.
// A missing version row is the pre-upgrade baseline, not a publish event.
func readAnnouncementOptions(db *gorm.DB) (announcementOptions, error) {
	state := announcementOptions{enabled: true}
	keys := []string{noticeOption, announcementListOption, announcementEnabledOption, announcementPublicationKey}
	var rows []Option
	if err := db.Where(map[string]any{"key": keys}).Find(&rows).Error; err != nil {
		return state, err
	}
	for _, row := range rows {
		switch row.Key {
		case noticeOption:
			state.notice = row.Value
		case announcementListOption:
			state.list = row.Value
		case announcementEnabledOption:
			state.enabled, _ = strconv.ParseBool(row.Value)
		case announcementPublicationKey:
			if row.Value != "" {
				if err := common.UnmarshalJsonStr(row.Value, &state.publications); err != nil {
					return state, err
				}
			}
		}
	}
	p := &state.publications
	if p.Notice != "" && p.NoticeDigest != announcementDigest(state.notice) {
		p.Notice = ""
	}
	if len(p.List) > 0 && p.ListDigest != announcementDigest(state.list) {
		p.List = nil
	}
	return state, nil
}

// A stable editor ID takes precedence. Legacy lists can lack IDs, so match
// unchanged rows before falling back to the editor's positional ID for edits.
// Each old row may supply at most one version in the new list.
func (p *announcementPublications) replaceList(before, after string) {
	old := console_setting.AnnouncementEntries(before)
	current := console_setting.AnnouncementEntries(after)
	remaining := make(map[string]console_setting.AnnouncementEntry, len(old))
	matched := make(map[string]console_setting.AnnouncementEntry, len(current))
	for _, entry := range old {
		remaining[entry.ID] = entry
	}
	for _, entry := range current {
		if prior, ok := remaining[entry.ID]; ok && !prior.ImplicitID && !entry.ImplicitID {
			matched[entry.ID] = prior
			delete(remaining, prior.ID)
		}
	}
	for _, entry := range current {
		if _, ok := matched[entry.ID]; ok {
			continue
		}
		for _, prior := range old {
			if _, ok := remaining[prior.ID]; !ok || (!prior.ImplicitID && !entry.ImplicitID) {
				continue
			}
			sameNonce := entry.NotifyNonce != "" && entry.NotifyNonce == prior.NotifyNonce
			if sameNonce || (entry.Content == prior.Content && entry.PublishDate.Equal(prior.PublishDate)) {
				matched[entry.ID] = prior
				delete(remaining, prior.ID)
				break
			}
		}
	}

	next := make(map[string]string)
	for _, entry := range current {
		prior, existed := matched[entry.ID]
		if !existed {
			prior, existed = remaining[entry.ID]
		}
		switch {
		case !existed || (entry.NotifyNonce != "" && entry.NotifyNonce != prior.NotifyNonce):
			next[entry.ID] = common.GetUUID()
		case p.List[prior.ID] != "":
			next[entry.ID] = p.List[prior.ID]
		}
	}
	p.List, p.ListDigest = next, announcementDigest(after)
}

// Serialize even the very first publication across instances. The initial
// write takes SQLite's writer lock before reading the previous options.
func saveAnnouncementPublications(tx *gorm.DB, values map[string]string) error {
	anchor := Option{Key: announcementPublicationKey}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&anchor).Error; err != nil {
		return err
	}
	// Acquire the anchor before taking the snapshot: a concurrent first save
	// can have added an option while this transaction was waiting for the lock.
	if err := lockForUpdate(tx).Select("key").Take(&anchor).Error; err != nil {
		return err
	}
	if anchor.Key != announcementPublicationKey {
		// Never store secrets under a collation-equivalent, publicly visible key.
		return common.NewMessage("Invalid parameters")
	}
	state, err := readAnnouncementOptions(tx)
	if err != nil {
		return err
	}
	p := &state.publications
	if notice, ok := values[noticeOption]; ok && notice != state.notice {
		p.Notice, p.NoticeDigest, p.NoticeDate = "", "", time.Time{}
		if strings.TrimSpace(notice) != "" {
			p.Notice = common.GetUUID()
			p.NoticeDate = time.Now().UTC()
			p.NoticeDigest = announcementDigest(notice)
		}
	}
	if list, ok := values[announcementListOption]; ok && list != state.list {
		p.replaceList(state.list, list)
	}
	data, err := common.Marshal(p)
	if err != nil {
		return err
	}
	return tx.Model(&anchor).Update("value", string(data)).Error
}

// Account-specific opaque versions cannot be transferred between users, even
// if the browser switches accounts while the acknowledgment dialog is open.
func (state announcementOptions) visibleTo(userID int, now time.Time) []PendingAnnouncement {
	account := strconv.Itoa(userID)
	p := state.publications
	items := make([]PendingAnnouncement, 0, len(p.List)+1)
	if p.Notice != "" && !p.NoticeDate.IsZero() && !p.NoticeDate.After(now) {
		items = append(items, PendingAnnouncement{
			Version: common.HmacSha256(account, p.Notice), Source: "notice",
			Content: state.notice, PublishDate: p.NoticeDate,
		})
	}
	if !state.enabled || len(p.List) == 0 {
		return items
	}
	for _, entry := range console_setting.AnnouncementEntries(state.list) {
		secret := p.List[entry.ID]
		if secret == "" || entry.PublishDate.IsZero() || entry.PublishDate.After(now) {
			continue
		}
		items = append(items, PendingAnnouncement{
			Version: common.HmacSha256(account, secret), Source: "announcement",
			Content: entry.Content, Extra: entry.Extra, Type: entry.Type, PublishDate: entry.PublishDate,
		})
	}
	slices.SortStableFunc(items, func(a, b PendingAnnouncement) int { return b.PublishDate.Compare(a.PublishDate) })
	return items
}

func GetPendingAnnouncements(userID int) ([]PendingAnnouncement, error) {
	if userID <= 0 {
		return nil, common.NewMessage("Not logged in")
	}
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		announcementOptionMu.RLock()
		defer announcementOptionMu.RUnlock()
	}
	state, err := readAnnouncementOptions(DB)
	if err != nil {
		return nil, err
	}
	items := state.visibleTo(userID, time.Now())
	if len(items) == 0 {
		return items, nil
	}
	versions := make([]string, len(items))
	for i, item := range items {
		versions[i] = item.Version
	}
	var confirmed []string
	if err := DB.Model(&AnnouncementReceipt{}).Where(map[string]any{"user_id": userID, "version": versions}).
		Pluck("version", &confirmed).Error; err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(confirmed))
	for _, version := range confirmed {
		seen[version] = true
	}
	return slices.DeleteFunc(items, func(item PendingAnnouncement) bool {
		return seen[item.Version]
	}), nil
}

var ErrInvalidAnnouncementVersions = common.NewMessage("Announcements have changed. Refresh and try again.")

func AcknowledgeAnnouncements(userID int, versions []string) error {
	if userID <= 0 || len(versions) == 0 || len(versions) > 101 {
		return ErrInvalidAnnouncementVersions
	}
	requested := make(map[string]bool, len(versions))
	for _, version := range versions {
		if len(version) != 64 {
			return ErrInvalidAnnouncementVersions
		}
		requested[version] = true
	}

	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		announcementOptionMu.Lock()
		defer announcementOptionMu.Unlock()
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		// Validate at a single snapshot without locking global options for every
		// user. A concurrent resend has a new secret, so this can never confirm it.
		state, err := readAnnouncementOptions(tx)
		if err != nil {
			return err
		}
		now := time.Now()
		receipts := make([]AnnouncementReceipt, 0, len(requested))
		for _, item := range state.visibleTo(userID, now) {
			if requested[item.Version] {
				receipts = append(receipts, AnnouncementReceipt{UserID: userID, Version: item.Version, AcknowledgedAt: now.Unix()})
			}
		}
		if len(receipts) != len(requested) {
			return ErrInvalidAnnouncementVersions
		}
		// Concurrent devices may see different display orders for the same set.
		slices.SortFunc(receipts, func(a, b AnnouncementReceipt) int { return strings.Compare(a.Version, b.Version) })
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&receipts).Error
	})
}
