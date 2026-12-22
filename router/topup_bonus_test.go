package router

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	mysqlDSN "github.com/go-sql-driver/mysql"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestEpayTopUpBonusDatabaseMatrix(t *testing.T) {
	require.NoError(t, i18n.Init())
	gin.SetMode(gin.TestMode)
	for _, dialect := range []struct{ name, env, logEnv string }{
		{"sqlite", "", ""},
		{"mysql", "TEST_BONUS_MYSQL_DSN", "TEST_BONUS_MYSQL_LOG_DSN"},
		{"postgres", "TEST_BONUS_POSTGRES_DSN", "TEST_BONUS_POSTGRES_LOG_DSN"},
	} {
		t.Run(dialect.name, func(t *testing.T) {
			dsn, logDSN := os.Getenv(dialect.env), os.Getenv(dialect.logEnv)
			if dialect.env != "" && (dsn == "" || logDSN == "") {
				t.Skip("dedicated empty loopback main and log databases are required")
			}
			t.Setenv("SQL_DSN", dsn)
			t.Setenv("LOG_SQL_DSN", logDSN)
			for _, raw := range []string{dsn, logDSN} {
				if raw == "" {
					continue
				}
				var host string
				var driver gorm.Dialector
				if dialect.name == "mysql" {
					cfg, err := mysqlDSN.ParseDSN(raw)
					require.NoError(t, err)
					require.Equal(t, "tcp", cfg.Net)
					host, _, err = net.SplitHostPort(cfg.Addr)
					require.NoError(t, err)
					driver = mysql.Open(raw)
				} else {
					u, err := url.Parse(raw)
					require.NoError(t, err)
					require.NotContains(t, u.Query(), "host", "the test DSN cannot override the checked loopback host")
					host = u.Hostname()
					driver = postgres.Open(raw)
				}
				require.True(t, net.ParseIP(host).IsLoopback(), "only synthetic loopback databases are supported")
				db, err := gorm.Open(driver, &gorm.Config{})
				require.NoError(t, err)
				pool, err := db.DB()
				require.NoError(t, err)
				tables, err := db.Migrator().GetTables()
				require.NoError(t, pool.Close())
				require.NoError(t, err)
				require.Empty(t, tables, "the isolation gate must pass before either database can migrate")
			}
			require.True(t, dsn == "" || dsn != logDSN, "the server log database must be separate")

			oldDB, oldLog := model.DB, model.LOG_DB
			oldMainKind, oldLogKind := common.MainDatabaseType(), common.LogDatabaseType()
			oldMaster, oldSQLite := common.IsMasterNode, common.SQLitePath
			oldRedis, oldAPI, oldCritical := common.RedisEnabled, common.GlobalApiRateLimitEnable, common.CriticalRateLimitEnable
			oldSecret, oldUnit := common.SessionSecret, common.QuotaPerUnit
			oldOptionMap := common.OptionMap
			oldPayment, oldGeneral := *operation_setting.GetPaymentSetting(), *operation_setting.GetGeneralSetting()
			oldGateway, oldMerchant, oldKey := operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey
			oldPrice, oldMin, oldExchange := operation_setting.Price, operation_setting.MinTopUp, operation_setting.USDExchangeRate
			oldMethods, oldServer, oldCallback := operation_setting.PayMethods, system_setting.ServerAddress, operation_setting.CustomCallbackAddress
			oldRatios := common.TopupGroupRatio2JSONString()
			t.Cleanup(func() {
				if model.LOG_DB != nil && model.LOG_DB != model.DB && model.LOG_DB != oldLog {
					pool, err := model.LOG_DB.DB()
					if assert.NoError(t, err) {
						assert.NoError(t, pool.Close())
					}
				}
				if model.DB != nil && model.DB != oldDB {
					pool, err := model.DB.DB()
					if assert.NoError(t, err) {
						assert.NoError(t, pool.Close())
					}
				}
				t.Setenv("LOG_SQL_DSN", "")
				common.SetDatabaseTypes(oldMainKind, oldLogKind)
				common.IsMasterNode = false
				model.DB = oldDB
				assert.NoError(t, model.InitLogDB()) // Restore model dialect quoting, without migrating.
				common.SetDatabaseTypes(oldMainKind, oldLogKind)
				model.LOG_DB = oldLog
				common.IsMasterNode, common.SQLitePath = oldMaster, oldSQLite
				common.RedisEnabled, common.GlobalApiRateLimitEnable, common.CriticalRateLimitEnable = oldRedis, oldAPI, oldCritical
				common.SessionSecret, common.QuotaPerUnit = oldSecret, oldUnit
				common.OptionMap = oldOptionMap
				*operation_setting.GetPaymentSetting(), *operation_setting.GetGeneralSetting() = oldPayment, oldGeneral
				operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey = oldGateway, oldMerchant, oldKey
				operation_setting.Price, operation_setting.MinTopUp, operation_setting.USDExchangeRate = oldPrice, oldMin, oldExchange
				operation_setting.PayMethods, system_setting.ServerAddress, operation_setting.CustomCallbackAddress = oldMethods, oldServer, oldCallback
				assert.NoError(t, common.UpdateTopupGroupRatioByJSONString(oldRatios))
			})
			common.IsMasterNode = true
			common.SQLitePath = filepath.Join(t.TempDir(), "bonus.db") + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_txlock=immediate"
			common.RedisEnabled, common.GlobalApiRateLimitEnable, common.CriticalRateLimitEnable = false, false, false
			common.SessionSecret, common.QuotaPerUnit = "synthetic-topup-bonus-test-session", 500_000
			common.OptionMap = map[string]string{operation_setting.TopUpBonusOptionKey: operation_setting.DefaultTopUpBonus}
			operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeCNY
			payment := operation_setting.GetPaymentSetting()
			payment.ComplianceConfirmed, payment.ComplianceTermsVersion = true, operation_setting.CurrentComplianceTermsVersion
			payment.EpaySignType, payment.AmountDiscount = operation_setting.EpaySignTypeMD5, nil
			operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey = "http://127.0.0.1:1", "synthetic-e2e", "synthetic-test-only-epay"
			operation_setting.PayMethods = []map[string]string{{"type": "alipay"}}
			operation_setting.CustomCallbackAddress, system_setting.ServerAddress = "", "http://127.0.0.1:1"
			operation_setting.Price, operation_setting.MinTopUp, operation_setting.USDExchangeRate = 1, 1, 1
			require.NoError(t, common.UpdateTopupGroupRatioByJSONString(`{"default":1}`))
			require.NoError(t, model.InitDB())
			require.NoError(t, model.InitLogDB())
			var storedOrders int64
			require.NoError(t, model.DB.Model(&model.TopUp{}).Count(&storedOrders).Error)
			require.Zero(t, storedOrders, "only disposable databases are allowed")

			engine := gin.New()
			SetApiRouter(engine)
			users := []model.User{
				{Username: "bonus-owner", AffCode: "tg-root", Role: common.RoleRootUser, Status: common.UserStatusEnabled, Group: "default"},
				{Username: "bonus-admin", AffCode: "tg-admin", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, Group: "default"},
				{Username: "bonus-member", AffCode: "tg-buyer", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default"},
			}
			require.NoError(t, model.DB.Create(&users).Error)
			tokens := make([]string, len(users))
			for i, user := range users {
				session, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "topup-bonus-fixture")
				require.NoError(t, err)
				tokens[i] = session.AccessToken
			}
			siteOwner, admin, buyer := tokens[0], tokens[1], tokens[2]
			buyerID := users[2].Id
			type result struct {
				Success     bool              `json:"success"`
				Message     string            `json:"message"`
				MessageKey  string            `json:"message_key"`
				Data        common.RawMessage `json:"data"`
				BaseQuota   int               `json:"base_quota"`
				BonusQuota  int               `json:"bonus_quota"`
				BonusReason string            `json:"bonus_ineligible_reason"`
			}
			request := func(method, path, token, contentType, body string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(method, path, strings.NewReader(body))
				if token != "" {
					req.Header.Set("Authorization", "Bearer "+token)
				}
				if contentType != "" {
					req.Header.Set("Content-Type", contentType)
				}
				rec := httptest.NewRecorder()
				engine.ServeHTTP(rec, req)
				return rec
			}
			send := func(method, path, token, body string) result {
				rec := request(method, path, token, "application/json", body)
				require.Equal(t, http.StatusOK, rec.Code)
				var reply result
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &reply))
				return reply
			}
			update := func(raw, token string) *httptest.ResponseRecorder {
				body, err := common.Marshal(map[string]string{"key": operation_setting.TopUpBonusOptionKey, "value": raw})
				require.NoError(t, err)
				return request(http.MethodPut, "/api/option/", token, "application/json", string(body))
			}
			set := func(raw string) {
				rec := update(raw, siteOwner)
				require.Equal(t, http.StatusOK, rec.Code)
				var reply result
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &reply))
				require.True(t, reply.Success, reply.MessageKey)
			}
			quote := func(amount int) result {
				return send(http.MethodPost, "/api/user/amount", buyer, fmt.Sprintf(`{"amount":%d}`, amount))
			}
			pay := func(body string) model.TopUp {
				r := send(http.MethodPost, "/api/user/pay", buyer, body)
				require.Equal(t, "success", r.Message, r.MessageKey)
				var params map[string]string
				require.NoError(t, common.Unmarshal(r.Data, &params))
				order := model.GetTopUpByTradeNo(params["out_trade_no"])
				require.NotNil(t, order)
				assert.Equal(t, fmt.Sprintf("%.2f", order.Money), params["money"])
				return *order
			}
			wallet := func() int {
				var q int
				require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", buyerID).Pluck("quota", &q).Error)
				return q
			}
			walletTo := func(q int) {
				require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", buyerID).Update("quota", q).Error)
			}
			orderStatus := func(order model.TopUp) string {
				row := model.GetTopUpByTradeNo(order.TradeNo)
				require.NotNil(t, row)
				return row.Status
			}
			client, err := epay.NewClient(&epay.Config{PartnerID: operation_setting.EpayId, Key: operation_setting.EpayKey}, operation_setting.PayAddress)
			require.NoError(t, err)
			callback := func(order model.TopUp, amount, status string, goodSign bool, method string) *httptest.ResponseRecorder {
				params, err := client.SignParams(map[string]string{
					"type": "alipay", "money": amount, "out_trade_no": order.TradeNo, "trade_status": status,
				})
				require.NoError(t, err)
				if !goodSign {
					params["sign"] = "invalid-test-signature"
				}
				form := url.Values{}
				for k, v := range params {
					form.Set(k, v)
				}
				path := "/api/user/epay/notify"
				if method == http.MethodGet {
					return request(method, path+"?"+form.Encode(), "", "", "")
				}
				return request(method, path, "", "application/x-www-form-urlencoded", form.Encode())
			}
			complete := func(order model.TopUp, role string) *httptest.ResponseRecorder {
				return request(http.MethodPost, "/api/user/topup/complete", role, "application/json",
					fmt.Sprintf(`{"trade_no":%q}`, order.TradeNo))
			}
			const fixed = `{"mode":"fixed","rules":[{"amount":100,"value":5},{"amount":200,"value":12}]}`
			const percent = `{"mode":"percent","rules":[{"amount":200,"value":5.5},{"amount":100,"value":3}]}`
			const off = `{"mode":"off","rules":[]}`
			const staleKey = "Top-up quote has changed. Refresh the quote and try again."
			assert.Zero(t, quote(100).BonusQuota)
			for i, token := range []string{"", buyer, admin} {
				want := http.StatusForbidden
				if i == 0 {
					want = http.StatusUnauthorized
				}
				assert.Equal(t, want, update(fixed, token).Code)
			}
			assert.Zero(t, quote(100).BonusQuota)
			set(fixed)
			for _, invalid := range []string{
				`{"mode":"invalid","rules":[]}`, `{"mode":"fixed","rules":[]}`, `{"mode":"off","rules":null}`,
				`{"mode":"fixed","rules":[{"amount":10,"value":"1"}]}`, `{"mode":"percent","rules":[{"amount":10,"value":100.01}]}`,
				`{"mode":"fixed","rules":[{"amount":10,"value":10.01}]}`, `{"mode":"off","rules":[{"amount":10,"value":1000}]}`,
				`{"mode":"fixed","rules":[{"amount":10.001,"value":1}]}`, `{"mode":"fixed","rules":[{"amount":10,"value":0}]}`,
				`{"mode":"fixed","rules":[{"amount":1000000.01,"value":1}]}`, `{"mode":"fixed","rules":[{"amount":10,"value":-1}]}`,
				`{"mode":"fixed","rules":[{"amount":10,"value":1},{"amount":10.00,"value":2}]}`,
				`{"mode":"fixed","rules":[{"amount":10,"value":1,"unknown":1}]}`, `{"mode":"off","rules":[]}{}`,
			} {
				rec := update(invalid, siteOwner)
				var reply result
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &reply))
				assert.False(t, reply.Success)
				assert.Equal(t, "Invalid top-up bonus configuration", reply.MessageKey)
			}
			excess := make([]string, 51)
			for i := range excess {
				excess[i] = fmt.Sprintf(`{"amount":%d,"value":1}`, i+1)
			}
			rec := update(`{"mode":"fixed","rules":[`+strings.Join(excess, ",")+"]}", siteOwner)
			assert.Contains(t, rec.Body.String(), "Invalid top-up bonus configuration")
			require.NoError(t, model.LoadOptionsFromDatabase())
			assert.Contains(t, string(send(http.MethodGet, "/api/user/topup/info", buyer, "").Data), `"topup_bonus":{"mode":"fixed"`)
			fixedQuote := quote(100)
			assert.Equal(t, "success", fixedQuote.Message)
			assert.Equal(t, `"100.00"`, string(fixedQuote.Data))
			assert.Equal(t, 50_000_000, fixedQuote.BaseQuota)
			assert.Equal(t, 2_500_000, fixedQuote.BonusQuota)
			assert.Zero(t, quote(101).BonusQuota)
			// Disabling does not erase a valid preset; it merely stops quoting gifts.
			set(`{"mode":"off","rules":[{"amount":100,"value":5}]}`)
			require.NoError(t, model.LoadOptionsFromDatabase())
			assert.Zero(t, quote(100).BonusQuota)
			var saved model.Option
			require.NoError(t, model.DB.Where(map[string]any{"key": operation_setting.TopUpBonusOptionKey}).First(&saved).Error)
			assert.Equal(t, `{"mode":"off","rules":[{"amount":100,"value":5}]}`, saved.Value)
			set(fixed)

			payment.AmountDiscount = map[int]float64{100: 0.9}
			discounted := quote(100)
			assert.Equal(t, `"90.00"`, string(discounted.Data))
			assert.Equal(t, 50_000_000, discounted.BaseQuota)
			assert.Zero(t, discounted.BonusQuota)
			assert.Equal(t, "discount", discounted.BonusReason)
			payment.AmountDiscount = nil
			operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeUSD
			assert.Zero(t, quote(100).BonusQuota)
			assert.NotContains(t, string(send(http.MethodGet, "/api/user/topup/info", buyer, "").Data), "topup_bonus")
			operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeCNY

			set(percent)
			operation_setting.USDExchangeRate = 2
			pctQuote := quote(203)
			assert.Equal(t, 2_790_000, pctQuote.BonusQuota, "203 x 5.5% -> 11.16 CNY, then /2 times quota unit")
			assert.Equal(t, 750_000, quote(100).BonusQuota, "lower rule only")
			operation_setting.USDExchangeRate = 1
			set(fixed)
			require.NoError(t, common.UpdateTopupGroupRatioByJSONString(`{"default":1.25}`))
			multiplied := quote(80)
			assert.Equal(t, `"100.00"`, string(multiplied.Data))
			assert.Equal(t, 40_000_000, multiplied.BaseQuota)
			assert.Equal(t, 2_500_000, multiplied.BonusQuota)
			require.NoError(t, common.UpdateTopupGroupRatioByJSONString(`{"default":1}`))

			for _, stale := range []string{
				`{"amount":100,"payment_method":"alipay","expected_bonus_quota":0,"expected_pay_money":"100.00"}`,
				`{"amount":100,"payment_method":"alipay","expected_bonus_quota":2500000,"expected_pay_money":"99.99"}`,
			} {
				res := send(http.MethodPost, "/api/user/pay", buyer, stale)
				assert.Equal(t, "error", res.Message)
				assert.Equal(t, staleKey, res.MessageKey)
			}
			malformed := send(http.MethodPost, "/api/user/pay", buyer, `{"amount":100,"payment_method":"alipay","expected_bonus_quota":null}`)
			assert.Equal(t, "Invalid parameters", malformed.MessageKey)
			walletTo(common.MaxWalletQuota - 52_499_999)
			assert.Equal(t, "Top-up quota limit exceeded", quote(100).MessageKey)
			walletTo(0)
			require.NoError(t, model.DB.Model(&model.TopUp{}).Count(&storedOrders).Error)
			assert.Zero(t, storedOrders, "stale or malformed quotes never create orders")

			order := pay(`{"amount":100,"payment_method":"alipay","expected_bonus_quota":2500000,"expected_pay_money":"100.00"}`)
			assert.Equal(t, int64(100), order.Amount)
			assert.Equal(t, 100.0, order.Money)
			assert.Equal(t, 50_000_000, order.BaseQuota)
			assert.Equal(t, 2_500_000, order.BonusQuota)
			history := send(http.MethodGet, "/api/user/topup/self", buyer, "")
			require.True(t, history.Success)
			assert.Contains(t, string(history.Data), `"status":"pending"`)
			assert.Contains(t, string(history.Data), `"base_quota":50000000`)
			assert.Contains(t, string(history.Data), `"bonus_quota":2500000`)
			assert.NotContains(t, string(send(http.MethodGet, "/api/user/topup/self", admin, "").Data), order.TradeNo)

			set(percent) // Later price/campaign changes must not affect pending orders.
			operation_setting.USDExchangeRate = 2
			assert.Equal(t, "fail", callback(order, "100.00", epay.StatusTradeSuccess, false, http.MethodGet).Body.String())
			assert.Equal(t, "fail", callback(order, "99.99", epay.StatusTradeSuccess, true, http.MethodPost).Body.String())
			assert.Equal(t, "fail", callback(order, "100.001", epay.StatusTradeSuccess, true, http.MethodPost).Body.String())
			assert.Equal(t, "success", callback(order, "100.00", "WAIT_BUYER_PAY", true, http.MethodPost).Body.String())
			assert.Equal(t, common.TopUpStatusPending, orderStatus(order))
			assert.Zero(t, wallet())
			walletTo(common.MaxWalletQuota - 52_499_999)
			assert.Equal(t, "fail", callback(order, "100.00", epay.StatusTradeSuccess, true, http.MethodPost).Body.String())
			assert.Equal(t, common.TopUpStatusPending, orderStatus(order))
			assert.Equal(t, common.MaxWalletQuota-52_499_999, wallet())
			walletTo(0)
			operation_setting.USDExchangeRate = 1

			// Bypass only the local mutex (call the model, not the HTTP lock) to
			// ensure two independent workers still credit this order no more than once.
			var all [2]bool
			var errs [2]error
			var ready sync.WaitGroup
			start := make(chan struct{})
			for i := range all {
				ready.Go(func() {
					<-start
					all[i], errs[i] = model.RechargeEpay(order.TradeNo, "alipay", "100.000", "127.0.0.1")
				})
			}
			close(start)
			ready.Wait()
			require.NoError(t, errs[0])
			require.NoError(t, errs[1])
			assert.ElementsMatch(t, []bool{false, true}, all[:])
			assert.Equal(t, common.TopUpStatusSuccess, orderStatus(order))
			assert.Equal(t, "success", callback(order, "100.00", epay.StatusTradeSuccess, true, http.MethodGet).Body.String())
			assert.Equal(t, "fail", callback(order, "101.00", epay.StatusTradeSuccess, true, http.MethodGet).Body.String())
			assert.Equal(t, 52_500_000, wallet())
			after := send(http.MethodGet, "/api/user/topup", admin, "")
			assert.Contains(t, string(after.Data), `"status":"success"`)

			set(fixed)
			manual := pay(`{"amount":100,"payment_method":"alipay"}`)
			assert.Equal(t, 2_500_000, manual.BonusQuota)
			set(off)
			want := http.StatusForbidden
			assert.Equal(t, want, complete(manual, buyer).Code)
			for range 2 {
				rec := complete(manual, admin)
				require.Equal(t, http.StatusOK, rec.Code)
				assert.Contains(t, rec.Body.String(), `"success":true`)
			}
			assert.Equal(t, "success", callback(manual, "100.00", epay.StatusTradeSuccess, true, http.MethodPost).Body.String())
			assert.Equal(t, 105_000_000, wallet())

			oldCheckout := pay(`{"amount":100,"payment_method":"alipay","expected_bonus_quota":0}`)
			assert.Zero(t, oldCheckout.BaseQuota)
			assert.Zero(t, oldCheckout.BonusQuota)
			require.Equal(t, "success", callback(oldCheckout, "100.00", epay.StatusTradeSuccess, true, http.MethodPost).Body.String())
			assert.Equal(t, 155_000_000, wallet())
			var logs []model.Log
			require.NoError(t, model.LOG_DB.Where("user_id = ? AND type = ?", buyerID, model.LogTypeTopup).Order("id").Find(&logs).Error)
			require.Len(t, logs, 3)
			for i, log := range logs {
				var receipt struct {
					Parts []common.Message  `json:"content_parts"`
					Admin map[string]string `json:"admin_info"`
				}
				require.NoError(t, common.UnmarshalJsonStr(log.Other, &receipt))
				require.Len(t, receipt.Parts, 1)
				wantKey := "Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}"
				wantProvider := "epay"
				wantWallet := "¥105.000000"
				if i == 1 {
					wantKey = "Administrator completed the order, amount added: {{quota}}, payment amount: {{amount}}"
					wantProvider = "admin"
				} else if i == 2 {
					wantWallet = "¥100.000000"
				}
				assert.Equal(t, wantKey, receipt.Parts[0].Key)
				assert.Equal(t, "100.000000", receipt.Parts[0].Params["amount"])
				assert.Equal(t, wantWallet, receipt.Parts[0].Params["quota"])
				assert.Equal(t, "alipay", receipt.Admin["payment_method"])
				assert.Equal(t, wantProvider, receipt.Admin["callback_payment_method"])
			}
			set(fixed)
			require.NoError(t, model.DB.Where(map[string]any{"key": operation_setting.TopUpBonusOptionKey}).Delete(&model.Option{}).Error)
			require.NoError(t, model.LoadOptionsFromDatabase())
			assert.Zero(t, quote(100).BonusQuota, "deleting the persisted setting must not leave the prior campaign active")
			set(fixed)
			require.NoError(t, model.DB.Model(&model.Option{}).Where(map[string]any{"key": operation_setting.TopUpBonusOptionKey}).
				Update("value", `{"mode":"fixed","rules":null}`).Error)
			require.NoError(t, model.LoadOptionsFromDatabase())
			assert.Zero(t, quote(100).BonusQuota, "corrupt stored settings must fail closed on refresh")
		})
	}
}
