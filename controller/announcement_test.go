package controller

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const noticeBEList = "console_setting.announcements"

func setupNoticeBE(t *testing.T, legacy ...model.Option) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	prevDB, prevDialect := model.DB, common.MainDatabaseType()
	settings := console_setting.GetConsoleSetting()
	prevSettings, prevOptions := *settings, common.OptionMap
	t.Cleanup(func() {
		model.DB = prevDB
		common.SetMainDatabaseType(prevDialect)
		*settings, common.OptionMap = prevSettings, prevOptions
		require.NoError(t, sqlDB.Close())
	})
	model.DB = db
	common.SetMainDatabaseType(common.DatabaseTypeSQLite)
	common.OptionMap = make(map[string]string)
	settings.Announcements, settings.AnnouncementsEnabled = "", true
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SystemTask{}))
	if len(legacy) > 0 {
		require.NoError(t, db.Create(&legacy).Error)
	}
	require.NoError(t, db.AutoMigrate(&model.AnnouncementReceipt{}))
	return db
}

func pendingNoticeBE(t *testing.T, userID int) []model.PendingAnnouncement {
	t.Helper()
	c, response := newAuthenticatedContext(t, http.MethodGet, "/api/user/announcements", nil, userID)
	GetPendingAnnouncements(c)
	require.Equal(t, http.StatusOK, response.Code)
	assert.Contains(t, response.Header().Get("Cache-Control"), "no-store")
	payload := decodeAPIResponse(t, response)
	require.True(t, payload.Success, response.Body.String())
	var data struct {
		Items []model.PendingAnnouncement `json:"items"`
	}
	require.NoError(t, common.Unmarshal(payload.Data, &data))
	require.NotNil(t, data.Items)
	return data.Items
}

func TestAnnouncementLegacyAndPublicationLifecycle(t *testing.T) {
	const legacyList = `[{"content":"old","publishDate":"2020-01-01T00:00:00Z"}]`
	setupNoticeBE(t, model.Option{Key: "Notice", Value: "old notice"}, model.Option{Key: noticeBEList, Value: legacyList})
	assert.Empty(t, pendingNoticeBE(t, 1))
	require.NoError(t, model.UpdateOptionsBulk(map[string]string{"Notice": "old notice", noticeBEList: legacyList}))
	assert.Empty(t, pendingNoticeBE(t, 1))

	const old = `{"id":1,"content":"corrected","publishDate":"2020-01-01T00:00:00Z"}`
	const added = `{"id":2,"content":"new","publishDate":"2021-06-01T12:30:00+08:00","type":"warning","extra":"note","version":"forged","notifyNonce":"a"}`
	require.NoError(t, model.UpdateOption(noticeBEList, "["+added+","+old+"]"))
	first := pendingNoticeBE(t, 1)
	require.Len(t, first, 1)
	assert.Equal(t, "announcement", first[0].Source)
	assert.Equal(t, "new", first[0].Content)
	assert.Equal(t, "warning", first[0].Type)
	assert.Equal(t, "note", first[0].Extra)
	assert.Equal(t, "2021-06-01T04:30:00Z", first[0].PublishDate.UTC().Format(time.RFC3339))
	version := first[0].Version
	require.Len(t, version, 64)
	require.NoError(t, model.AcknowledgeAnnouncements(1, []string{version}))

	edited := strings.Replace(added, "new", "fixed", 1)
	require.NoError(t, model.UpdateOption(noticeBEList, "["+old+","+edited+"]"))
	assert.Empty(t, pendingNoticeBE(t, 1), "a correction or reorder is not a resend")
	unread := pendingNoticeBE(t, 2)
	require.Len(t, unread, 1)
	assert.Equal(t, "fixed", unread[0].Content)
	require.NoError(t, model.UpdateOption("console_setting.announcements_enabled", "false"))
	assert.Empty(t, pendingNoticeBE(t, 2))
	require.NoError(t, model.UpdateOption("Notice", "current notice"))
	notice := pendingNoticeBE(t, 1)
	require.Len(t, notice, 1)
	assert.Equal(t, "notice", notice[0].Source)
	assert.Equal(t, "current notice", notice[0].Content)
	require.NoError(t, model.UpdateOption("Notice", "current notice"))
	assert.Equal(t, notice, pendingNoticeBE(t, 1))
	require.NoError(t, model.UpdateOption("console_setting.announcements_enabled", "true"))
	assert.Equal(t, notice, pendingNoticeBE(t, 1))
	assert.Len(t, pendingNoticeBE(t, 2), 2)

	resent := strings.Replace(edited, `"notifyNonce":"a"`, `"notifyNonce":"b"`, 1)
	require.NoError(t, model.UpdateOption(noticeBEList, "["+resent+"]"))
	items := pendingNoticeBE(t, 1)
	require.Len(t, items, 2)
	assert.Equal(t, notice[0], items[0])
	assert.NotEqual(t, version, items[1].Version)
	require.Error(t, model.AcknowledgeAnnouncements(1, []string{version}))
	require.NoError(t, model.UpdateOptionsBulk(map[string]string{noticeBEList: "[]", "Notice": ""}))
	assert.Empty(t, pendingNoticeBE(t, 1))
	require.Error(t, model.AcknowledgeAnnouncements(1, []string{items[1].Version}))
	require.NoError(t, model.UpdateOptionsBulk(map[string]string{noticeBEList: "[" + resent + "]", "Notice": "current notice"}))
	reposted := pendingNoticeBE(t, 1)
	require.Len(t, reposted, 2)
	assert.NotEqual(t, items[0].Version, reposted[0].Version)
	assert.NotEqual(t, items[1].Version, reposted[1].Version)
}

func TestAnnouncementLegacyRowsWithoutIDs(t *testing.T) {
	const old = `{"content":"history","publishDate":"2020-01-01T00:00:00Z"}`
	const added = `{"content":"addition","publishDate":"2021-01-01T00:00:00Z"}`
	setupNoticeBE(t, model.Option{Key: noticeBEList, Value: "[" + old + "]"})
	require.NoError(t, model.UpdateOption(noticeBEList, "["+added+","+old+"]"))
	items := pendingNoticeBE(t, 11)
	require.Len(t, items, 1)
	assert.Equal(t, "addition", items[0].Content)
	require.NoError(t, model.UpdateOption(noticeBEList, "["+old+","+added+"]"))
	assert.Equal(t, items, pendingNoticeBE(t, 11))
	require.NoError(t, model.AcknowledgeAnnouncements(11, []string{items[0].Version}))
	resent := strings.Replace(old, "{", `{"id":1,"notifyNonce":"manual",`, 1)
	require.NoError(t, model.UpdateOption(noticeBEList, "["+resent+","+added+"]"))
	items = pendingNoticeBE(t, 11)
	require.Len(t, items, 1)
	assert.Equal(t, "history", items[0].Content)
}

func TestAnnouncementScheduledVisibilityAndPublicStatus(t *testing.T) {
	setupNoticeBE(t)
	synctest.Test(t, func(t *testing.T) {
		// synctest advances the virtual clock exactly to the scheduled boundary.
		due := time.Now().UTC().Add(time.Hour)
		list := fmt.Sprintf(`[
			{"id":1,"content":"first","publishDate":"1999-04-01T00:00:00Z","notifyNonce":"editor-only","version":"forged"},
			{"id":2,"content":"scheduled","publishDate":%q},
			{"id":3,"content":"second","publishDate":"1999-04-01T00:05:00Z"}
		]`, due.Format(time.RFC3339))
		require.NoError(t, model.UpdateOption(noticeBEList, list))
		before := pendingNoticeBE(t, 12)
		require.Len(t, before, 2)
		assert.Equal(t, "second", before[0].Content)
		assert.Equal(t, "first", before[1].Content)

		c, response := newAuthenticatedContext(t, http.MethodGet, "/api/status", nil, 0)
		GetStatus(c)
		for _, hidden := range []string{"scheduled", "notifyNonce", "editor-only", "forged", before[0].Version} {
			assert.NotContains(t, response.Body.String(), hidden)
		}
		assert.Contains(t, response.Body.String(), `"content":"first"`)

		<-time.After(time.Hour)
		public := console_setting.GetAnnouncements()
		require.Len(t, public, 3)
		assert.Equal(t, "scheduled", public[0]["content"])
		require.NoError(t, model.AcknowledgeAnnouncements(12, []string{before[0].Version, before[1].Version}))
		after := pendingNoticeBE(t, 12)
		require.Len(t, after, 1)
		assert.Equal(t, "scheduled", after[0].Content)
		assert.Equal(t, due, after[0].PublishDate)
		require.NoError(t, model.UpdateOption(noticeBEList, strings.Replace(list, due.Format(time.RFC3339), due.Add(time.Hour).Format(time.RFC3339), 1)))
		require.Error(t, model.AcknowledgeAnnouncements(12, []string{after[0].Version}))
		assert.Empty(t, pendingNoticeBE(t, 12))
	})
}

func TestAnnouncementReceiptsAreAccountBoundAndIdempotent(t *testing.T) {
	db := setupNoticeBE(t)
	require.NoError(t, model.UpdateOption("Notice", "one"))
	a, b := pendingNoticeBE(t, 31), pendingNoticeBE(t, 32)
	require.Len(t, a, 1)
	require.Len(t, b, 1)
	assert.NotEqual(t, a[0].Version, b[0].Version)
	assert.Equal(t, a, pendingNoticeBE(t, 31))
	for _, versions := range [][]string{nil, {}, {a[0].Version}, {b[0].Version, strings.Repeat("f", 64)}} {
		c, response := newAuthenticatedContext(t, http.MethodPost, "/api/user/announcements/ack", map[string]any{"user_id": 31, "versions": versions}, 32)
		AcknowledgeAnnouncements(c)
		assert.False(t, decodeAPIResponse(t, response).Success, response.Body.String())
	}
	assert.Equal(t, a, pendingNoticeBE(t, 31))
	assert.Equal(t, b, pendingNoticeBE(t, 32))

	// A new publication after the dialog opens must not be acknowledged with it.
	require.NoError(t, model.UpdateOption(noticeBEList, `[{"id":5,"content":"two","publishDate":"2021-02-01T12:00:00Z"}]`))
	c, response := newAuthenticatedContext(t, http.MethodPost, "/api/user/announcements/ack", map[string]any{"user_id": 32, "versions": []string{a[0].Version, a[0].Version}}, 31)
	AcknowledgeAnnouncements(c)
	require.JSONEq(t, `{"success":true}`, response.Body.String())
	// Simulate a retry long after the first confirmation without wall-clock waits.
	var first model.AnnouncementReceipt
	require.NoError(t, db.First(&first).Error)
	assert.Positive(t, first.AcknowledgedAt)
	require.NoError(t, db.Model(&first).Update("acknowledged_at", 100).Error)
	require.NoError(t, model.AcknowledgeAnnouncements(31, []string{a[0].Version}))
	remaining := pendingNoticeBE(t, 31)
	require.Len(t, remaining, 1)
	assert.Equal(t, "two", remaining[0].Content)
	assert.Len(t, pendingNoticeBE(t, 32), 2)
	var receipts []model.AnnouncementReceipt
	require.NoError(t, db.Find(&receipts).Error)
	require.Len(t, receipts, 1)
	assert.Equal(t, 31, receipts[0].UserID)
	assert.Equal(t, a[0].Version, receipts[0].Version)
	assert.EqualValues(t, 100, receipts[0].AcknowledgedAt)
}

func TestAnnouncementAllVersionsAcrossDevices(t *testing.T) {
	db := setupNoticeBE(t)
	list := make([]map[string]any, 100)
	for i := range list {
		list[i] = map[string]any{"id": i + 1, "content": "same text", "publishDate": "2020-01-01T00:00:00Z"}
	}
	raw, err := common.Marshal(list)
	require.NoError(t, err)
	// Simultaneous first saves from both editors must retain both sources.
	var wg sync.WaitGroup
	var errs [2]error
	wg.Go(func() { errs[0] = model.UpdateOption("Notice", "also visible") })
	wg.Go(func() { errs[1] = model.UpdateOption(noticeBEList, string(raw)) })
	wg.Wait()
	require.NoError(t, errs[0])
	require.NoError(t, errs[1])
	items := pendingNoticeBE(t, 99)
	require.Len(t, items, 101)
	versions := make([]string, len(items))
	for i, item := range items {
		versions[i] = item.Version
	}
	for i := range errs {
		wg.Go(func() { errs[i] = model.AcknowledgeAnnouncements(99, versions) })
	}
	wg.Wait()
	for _, err := range errs {
		require.NoError(t, err)
	}
	require.NoError(t, db.AutoMigrate(&model.AnnouncementReceipt{}))
	assert.Empty(t, pendingNoticeBE(t, 99))
	var count int64
	require.NoError(t, db.Model(&model.AnnouncementReceipt{}).Count(&count).Error)
	assert.EqualValues(t, 101, count)
}

func TestAnnouncementFailuresAreAtomic(t *testing.T) {
	db := setupNoticeBE(t)
	require.NoError(t, model.UpdateOption("Notice", "before"))
	before := pendingNoticeBE(t, 7)
	require.Len(t, before, 1)
	require.Error(t, model.UpdateOption("AnnouncementPublicationSecret", "{}"))
	require.Error(t, model.UpdateOptionsBulk(map[string]string{"announcementpublicationsecret ": "{}"}))
	assert.NotContains(t, common.OptionMap, "AnnouncementPublicationSecret")
	for _, invalid := range []string{
		`[{"id":1,"content":"a","publishDate":"2021-01-01T00:00:00Z"},{"id":1,"content":"b","publishDate":"2021-01-01T00:00:00Z"}]`,
		`[{"id":3,"content":"a","publishDate":"2021-01-01T00:00:00Z","notifyNonce":123}]`,
	} {
		require.Error(t, model.UpdateOption(noticeBEList, invalid))
	}
	failure := errors.New("synthetic notice write failure")
	require.NoError(t, db.Callback().Update().Before("gorm:update").Register("notice_be_save_failure", func(tx *gorm.DB) {
		if option, ok := tx.Statement.Dest.(*model.Option); ok && option.Key == "Notice" {
			tx.AddError(failure)
		}
	}))
	require.ErrorIs(t, model.UpdateOption("Notice", "after"), failure)
	assert.Equal(t, "before", common.OptionMap["Notice"])
	assert.Equal(t, before, pendingNoticeBE(t, 7))

	require.NoError(t, db.Migrator().DropTable(&model.AnnouncementReceipt{}))
	c, response := newAuthenticatedContext(t, http.MethodPost, "/api/user/announcements/ack", map[string]any{"versions": []string{before[0].Version}}, 7)
	AcknowledgeAnnouncements(c)
	assert.False(t, decodeAPIResponse(t, response).Success)
	assert.NotContains(t, response.Body.String(), "announcement_receipts")
	require.NoError(t, db.AutoMigrate(&model.AnnouncementReceipt{}))
	assert.Equal(t, before, pendingNoticeBE(t, 7))

	c, response = newAuthenticatedContext(t, http.MethodGet, "/api/user/announcements?id=7", nil, 0)
	GetPendingAnnouncements(c)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	c, response = newAuthenticatedContext(t, http.MethodPost, "/api/user/announcements/ack", map[string]any{"versions": []string{before[0].Version}}, 0)
	AcknowledgeAnnouncements(c)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
}
