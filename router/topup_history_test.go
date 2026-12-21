package router

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestTopUpArchiveHistoryDatabaseMatrix(t *testing.T) {
	require.NoError(t, i18n.Init())
	gin.SetMode(gin.TestMode)

	for _, dbCase := range []struct {
		kind             common.DatabaseType
		env              string
		open             func(string) gorm.Dialector
		version          string
		readOnly         string
		readOnlyStatus   string
		readOnlyExpected string
	}{
		{common.DatabaseTypeSQLite, "", func(dsn string) gorm.Dialector { return sqlite.Open(dsn) },
			"SELECT sqlite_version()", "PRAGMA query_only = ON", "PRAGMA query_only", "1"},
		{common.DatabaseTypeMySQL, "TEST_TOPUP_HISTORY_MYSQL_DSN", func(dsn string) gorm.Dialector { return mysql.Open(dsn) },
			"SELECT VERSION()", "SET SESSION TRANSACTION READ ONLY",
			"SHOW SESSION VARIABLES LIKE '%read_only'", "ON"},
		{common.DatabaseTypePostgreSQL, "TEST_TOPUP_HISTORY_POSTGRES_DSN", func(dsn string) gorm.Dialector { return postgres.Open(dsn) },
			"SHOW server_version", "SET default_transaction_read_only = on", "SHOW default_transaction_read_only", "on"},
	} {
		t.Run(string(dbCase.kind), func(t *testing.T) {
			dsn := ":memory:"
			if dbCase.env != "" {
				dsn = os.Getenv(dbCase.env)
				if dsn == "" {
					t.Skip(dbCase.env + " requires an empty disposable database")
				}
			}
			db, err := gorm.Open(dbCase.open(dsn), &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			// Keep the read-only session setting on the same connection for all requests.
			sqlDB.SetMaxOpenConns(1)
			sqlDB.SetMaxIdleConns(1)
			oldDB, oldLogDB := model.DB, model.LOG_DB
			oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
			oldRedis, oldRate, oldSecret := common.RedisEnabled, common.GlobalApiRateLimitEnable, common.SessionSecret
			common.SetDatabaseTypes(dbCase.kind, dbCase.kind)
			model.DB, model.LOG_DB = db, db
			common.RedisEnabled, common.GlobalApiRateLimitEnable = false, false
			common.SessionSecret = "fixture-only-topup-history-test-secret"
			t.Cleanup(func() {
				model.DB, model.LOG_DB = oldDB, oldLogDB
				common.SetDatabaseTypes(oldMain, oldLog)
				common.RedisEnabled, common.GlobalApiRateLimitEnable, common.SessionSecret = oldRedis, oldRate, oldSecret
				assert.NoError(t, sqlDB.Close())
			})
			tables, err := db.Migrator().GetTables()
			require.NoError(t, err)
			require.Empty(t, tables, "top-up history regression requires an empty disposable database")
			require.NoError(t, db.AutoMigrate(&model.User{}, &model.UserSession{}, &model.TopUp{}))
			var version string
			require.NoError(t, db.Raw(dbCase.version).Scan(&version).Error)
			t.Logf("database version: %s", version)

			now := time.Now()
			older, recent := now.Add(-31*24*time.Hour).Unix(), now.Add(-29*24*time.Hour).Unix()
			users := []model.User{
				{Username: "archive-alice", AffCode: "archive-a", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", Quota: 101},
				{Username: "archive-bob", AffCode: "archive-b", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", Quota: 202},
				{Username: "archive-admin", AffCode: "archive-r", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, Group: "default", Quota: 303},
			}
			require.NoError(t, db.Create(&users).Error)
			tokens := make([]string, len(users))
			for i, user := range users {
				session, createErr := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "archive-history-test")
				require.NoError(t, createErr)
				tokens[i] = session.AccessToken
			}
			alice, bob, admin := tokens[0], tokens[1], tokens[2]

			const archive = "sub2api_archive"
			a, b := users[0].Id, users[1].Id
			rows := []model.TopUp{
				{UserId: a, TradeNo: "shared-a-archive", PaymentProvider: archive, CreateTime: older, Status: "failed", Amount: 10, Money: 8.25},
				{UserId: a, TradeNo: "shared-a-old-native", PaymentProvider: "epay", CreateTime: older, CompleteTime: recent, Status: "success"},
				{UserId: b, TradeNo: "shared-b-archive", PaymentProvider: archive, CreateTime: older, CompleteTime: older, Status: "success"},
				{UserId: a, TradeNo: "shared-a-recent-native", PaymentProvider: "epay", CreateTime: recent, Status: "pending"},
				{UserId: b, TradeNo: "shared-b-recent-native", PaymentProvider: "epay", CreateTime: recent, Status: "pending"},
				{UserId: a, TradeNo: "shared-a-recent-archive", PaymentProvider: archive, CreateTime: recent, Status: "expired"},
				{UserId: a, TradeNo: "shared-a-case-variant", PaymentProvider: "SUB2API_ARCHIVE", CreateTime: older, Status: "expired"},
				{UserId: a, TradeNo: "shared-a-space-variant", PaymentProvider: archive + " ", CreateTime: older, Status: "expired"},
				{UserId: a, TradeNo: "other-a-recent-native", PaymentProvider: "epay", CreateTime: recent, Status: "pending"},
			}
			require.NoError(t, db.Create(&rows).Error)
			require.NoError(t, db.Exec(dbCase.readOnly).Error)
			if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
				// Older MySQL 5.7 releases expose only tx_read_only.
				var modes []struct {
					Name  string `gorm:"column:Variable_name"`
					Value string
				}
				require.NoError(t, db.Raw(dbCase.readOnlyStatus).Scan(&modes).Error)
				found := false
				for _, mode := range modes {
					if mode.Name == "transaction_read_only" || mode.Name == "tx_read_only" {
						found = true
						require.Equal(t, dbCase.readOnlyExpected, mode.Value)
					}
				}
				require.True(t, found, "expected a MySQL session transaction read-only variable")
			} else {
				var readOnly string
				require.NoError(t, db.Raw(dbCase.readOnlyStatus).Scan(&readOnly).Error)
				require.Equal(t, dbCase.readOnlyExpected, readOnly)
			}

			engine := gin.New()
			SetApiRouter(engine)

			const self = "/api/user/topup/self"
			const all = "/api/user/topup"
			for _, tc := range []struct {
				name, path, token string
				want              int
			}{
				{"anonymous-self", self, "", http.StatusUnauthorized},
				{"anonymous-search", self + "?keyword=shared-%25", "", http.StatusUnauthorized},
				{"anonymous-admin", all, "", http.StatusUnauthorized},
				{"member-not-admin", all, alice, http.StatusForbidden},
			} {
				t.Run(tc.name, func(t *testing.T) {
					req := httptest.NewRequest(http.MethodGet, tc.path, nil)
					if tc.token != "" {
						req.Header.Set("Authorization", "Bearer "+tc.token)
					}
					rec := httptest.NewRecorder()
					engine.ServeHTTP(rec, req)
					assert.Equal(t, tc.want, rec.Code)
					assert.NotContains(t, rec.Body.String(), "shared-")
				})
			}

			for _, tc := range []struct {
				name, path, token, keyword string
				page, size, total          int
				rows                       []int
			}{
				{"alice-page-1", self, alice, "", 1, 2, 4, []int{8, 5}},
				{"alice-page-2", self, alice, "", 2, 2, 4, []int{3, 0}},
				{"bob-list", self, bob, "", 1, 5, 2, []int{4, 2}},
				{"alice-search-page-1", self, alice, "shared-%", 1, 2, 3, []int{5, 3}},
				{"alice-search-page-2", self, alice, "shared-%", 2, 2, 3, []int{0}},
				{"bob-same-keyword", self, bob, "shared-%", 1, 5, 2, []int{4, 2}},
				{"exact-own-archive", self, alice, "shared-a-archive", 1, 5, 1, []int{0}},
				{"exact-other-user-archive", self, alice, "shared-b-archive", 1, 5, 0, nil},
				{"exact-old-native", self, alice, "shared-a-old-native", 1, 5, 0, nil},
				{"exact-recent-native", self, alice, "shared-a-recent-native", 1, 5, 1, []int{3}},
				{"admin-unfiltered", all, admin, "", 1, 10, 9, []int{8, 7, 6, 5, 4, 3, 2, 1, 0}},
				{"admin-search-includes-old-native", all, admin, "shared-a-old-native", 1, 5, 1, []int{1}},
			} {
				t.Run(tc.name, func(t *testing.T) {
					q := url.Values{"p": {strconv.Itoa(tc.page)}, "page_size": {strconv.Itoa(tc.size)}}
					if tc.keyword != "" {
						q.Set("keyword", tc.keyword)
					}
					if tc.token == alice { // An ignored client value must not replace the login identity.
						q.Set("user_id", strconv.Itoa(b))
					}
					req := httptest.NewRequest(http.MethodGet, tc.path+"?"+q.Encode(), nil)
					req.Header.Set("Authorization", "Bearer "+tc.token)
					rec := httptest.NewRecorder()
					engine.ServeHTTP(rec, req)
					require.Equal(t, http.StatusOK, rec.Code)
					var reply struct {
						Success bool `json:"success"`
						Data    struct {
							Page     int           `json:"page"`
							PageSize int           `json:"page_size"`
							Total    int           `json:"total"`
							Items    []model.TopUp `json:"items"`
						} `json:"data"`
					}
					require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &reply))
					require.True(t, reply.Success)
					assert.Equal(t, tc.page, reply.Data.Page)
					assert.Equal(t, tc.size, reply.Data.PageSize)
					assert.Equal(t, tc.total, reply.Data.Total, "total must use the same filters as the page")
					want := make([]model.TopUp, 0, len(tc.rows))
					for _, i := range tc.rows {
						want = append(want, rows[i])
					}
					if len(want) == 0 {
						assert.Empty(t, reply.Data.Items)
					} else {
						assert.Equal(t, want, reply.Data.Items, "order and unmodified fields of visible records")
					}
				})
			}

			var after []model.TopUp
			require.NoError(t, db.Order("id").Find(&after).Error)
			assert.Equal(t, rows, after)
			var quotas []int
			require.NoError(t, db.Model(&model.User{}).Order("id").Pluck("quota", &quotas).Error)
			assert.Equal(t, []int{101, 202, 303}, quotas)
		})
	}
}
