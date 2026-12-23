package model

import (
	"fmt"
	"math"
	"os"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func insertUserForPaymentGuardTest(t *testing.T, id int, quota int) *User {
	t.Helper()
	user := &User{
		Id:       id,
		Username: "payment_guard_user",
		Status:   common.UserStatusEnabled,
		Quota:    quota,
	}
	require.NoError(t, DB.Create(user).Error)
	return user
}

func insertSubscriptionPlanForPaymentGuardTest(t *testing.T, id int) *SubscriptionPlan {
	t.Helper()
	plan := &SubscriptionPlan{
		Id:            id,
		Title:         "Guard Plan",
		PriceAmount:   9.99,
		Currency:      "USD",
		DurationUnit:  SubscriptionDurationMonth,
		DurationValue: 1,
		Enabled:       true,
		TotalAmount:   1000,
	}
	require.NoError(t, DB.Create(plan).Error)
	return plan
}

func insertSubscriptionOrderForPaymentGuardTest(t *testing.T, tradeNo string, userID int, planID int, paymentProvider string) {
	t.Helper()
	order := &SubscriptionOrder{
		UserId:          userID,
		PlanId:          planID,
		Money:           9.99,
		TradeNo:         tradeNo,
		PaymentMethod:   paymentProvider,
		PaymentProvider: paymentProvider,
		Status:          common.TopUpStatusPending,
		CreateTime:      time.Now().Unix(),
	}
	require.NoError(t, order.Insert())
}

func insertTopUpForPaymentGuardTest(t *testing.T, tradeNo string, userID int, paymentProvider string) {
	t.Helper()
	topUp := &TopUp{
		UserId:          userID,
		Amount:          2,
		Money:           9.99,
		TradeNo:         tradeNo,
		PaymentMethod:   paymentProvider,
		PaymentProvider: paymentProvider,
		Status:          common.TopUpStatusPending,
		CreateTime:      time.Now().Unix(),
	}
	require.NoError(t, topUp.Insert())
}

func getTopUpStatusForPaymentGuardTest(t *testing.T, tradeNo string) string {
	t.Helper()
	topUp := GetTopUpByTradeNo(tradeNo)
	require.NotNil(t, topUp)
	return topUp.Status
}

func countUserSubscriptionsForPaymentGuardTest(t *testing.T, userID int) int64 {
	t.Helper()
	var count int64
	require.NoError(t, DB.Model(&UserSubscription{}).Where("user_id = ?", userID).Count(&count).Error)
	return count
}

func getUserQuotaForPaymentGuardTest(t *testing.T, userID int) int {
	t.Helper()
	var user User
	require.NoError(t, DB.Select("quota").Where("id = ?", userID).First(&user).Error)
	return user.Quota
}

func TestRechargeWaffoPancake_RejectsMismatchedPaymentMethod(t *testing.T) {
	truncateTables(t)

	insertUserForPaymentGuardTest(t, 101, 0)
	insertTopUpForPaymentGuardTest(t, "waffo-pancake-guard", 101, PaymentProviderStripe)

	err := RechargeWaffoPancake("waffo-pancake-guard")
	require.Error(t, err)

	topUp := GetTopUpByTradeNo("waffo-pancake-guard")
	require.NotNil(t, topUp)
	assert.Equal(t, common.TopUpStatusPending, topUp.Status)
	assert.Equal(t, 0, getUserQuotaForPaymentGuardTest(t, 101))
}

func TestUpdatePendingTopUpStatus_RejectsMismatchedPaymentProvider(t *testing.T) {
	testCases := []struct {
		name                    string
		tradeNo                 string
		storedPaymentProvider   string
		expectedPaymentProvider string
		targetStatus            string
	}{
		{
			name:                    "stripe expire",
			tradeNo:                 "stripe-expire-guard",
			storedPaymentProvider:   PaymentProviderCreem,
			expectedPaymentProvider: PaymentProviderStripe,
			targetStatus:            common.TopUpStatusExpired,
		},
		{
			name:                    "waffo failed",
			tradeNo:                 "waffo-failed-guard",
			storedPaymentProvider:   PaymentProviderStripe,
			expectedPaymentProvider: PaymentProviderWaffo,
			targetStatus:            common.TopUpStatusFailed,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			truncateTables(t)
			insertUserForPaymentGuardTest(t, 150, 0)
			insertTopUpForPaymentGuardTest(t, tc.tradeNo, 150, tc.storedPaymentProvider)

			err := UpdatePendingTopUpStatus(tc.tradeNo, tc.expectedPaymentProvider, tc.targetStatus)
			require.ErrorIs(t, err, ErrPaymentMethodMismatch)
			assert.Equal(t, common.TopUpStatusPending, getTopUpStatusForPaymentGuardTest(t, tc.tradeNo))
		})
	}
}

func TestCompleteSubscriptionOrder_RejectsMismatchedPaymentProvider(t *testing.T) {
	truncateTables(t)

	insertUserForPaymentGuardTest(t, 202, 0)
	plan := insertSubscriptionPlanForPaymentGuardTest(t, 301)
	insertSubscriptionOrderForPaymentGuardTest(t, "sub-guard-order", 202, plan.Id, PaymentProviderStripe)

	err := CompleteSubscriptionOrder("sub-guard-order", `{"provider":"epay"}`, PaymentProviderEpay, "alipay")
	require.ErrorIs(t, err, ErrPaymentMethodMismatch)

	order := GetSubscriptionOrderByTradeNo("sub-guard-order")
	require.NotNil(t, order)
	assert.Equal(t, common.TopUpStatusPending, order.Status)
	assert.Zero(t, countUserSubscriptionsForPaymentGuardTest(t, 202))

	topUp := GetTopUpByTradeNo("sub-guard-order")
	assert.Nil(t, topUp)
}

func TestExpireSubscriptionOrder_RejectsMismatchedPaymentProvider(t *testing.T) {
	truncateTables(t)

	insertUserForPaymentGuardTest(t, 303, 0)
	plan := insertSubscriptionPlanForPaymentGuardTest(t, 401)
	insertSubscriptionOrderForPaymentGuardTest(t, "sub-expire-guard", 303, plan.Id, PaymentProviderStripe)

	err := ExpireSubscriptionOrder("sub-expire-guard", PaymentProviderCreem)
	require.ErrorIs(t, err, ErrPaymentMethodMismatch)

	order := GetSubscriptionOrderByTradeNo("sub-expire-guard")
	require.NotNil(t, order)
	assert.Equal(t, common.TopUpStatusPending, order.Status)
}

func createEpayTestOrder(t *testing.T, userId int, tradeNo string, provider string, status string) TopUp {
	t.Helper()
	topUp := TopUp{
		UserId:          userId,
		Amount:          2,
		Money:           10.0,
		TradeNo:         tradeNo,
		PaymentMethod:   "alipay",
		PaymentProvider: provider,
		CreateTime:      common.GetTimestamp(),
		Status:          status,
	}
	require.NoError(t, DB.Create(&topUp).Error)
	return topUp
}

func TestRechargeEpayCreditsQuotaExactlyOnce(t *testing.T) {
	truncateTables(t)

	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500000
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	user := insertUserForPaymentGuardTest(t, 501, 0)
	order := createEpayTestOrder(t, user.Id, "EPAYTESTONCE", PaymentProviderEpay, common.TopUpStatusPending)

	alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
	require.NoError(t, err)
	assert.False(t, alreadyDone)
	assert.Equal(t, 2*500000, getUserQuotaForPaymentGuardTest(t, user.Id))

	reloaded := GetTopUpByTradeNo(order.TradeNo)
	require.NotNil(t, reloaded)
	assert.Equal(t, common.TopUpStatusSuccess, reloaded.Status)
	assert.NotZero(t, reloaded.CompleteTime)

	alreadyDone, err = RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
	require.NoError(t, err)
	assert.True(t, alreadyDone)
	assert.Equal(t, 2*500000, getUserQuotaForPaymentGuardTest(t, user.Id))
}

func TestRechargeEpayKeepsRedisAndDatabaseCreditInSync(t *testing.T) {
	truncateTables(t)
	useUserCacheMiniRedis(t)

	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 5
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	user := insertUserForPaymentGuardTest(t, 502, 7)
	require.NoError(t, populateUserCache(*user))
	order := createEpayTestOrder(t, user.Id, "EPAYTESTREDISSYNC", PaymentProviderEpay, common.TopUpStatusPending)

	alreadyDone, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
	require.NoError(t, err)
	assert.False(t, alreadyDone)
	assert.Equal(t, 17, getUserQuotaForPaymentGuardTest(t, user.Id))
	cached, err := cacheGetUserBase(user.Id)
	require.NoError(t, err)
	assert.Equal(t, 17, cached.Quota)

	alreadyDone, err = RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
	require.NoError(t, err)
	assert.True(t, alreadyDone)
	cached, err = cacheGetUserBase(user.Id)
	require.NoError(t, err)
	assert.Equal(t, 17, cached.Quota)
}

func TestRechargeEpayUpdatesPaymentMethodToActual(t *testing.T) {
	truncateTables(t)

	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500000
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	user := insertUserForPaymentGuardTest(t, 503, 0)
	order := createEpayTestOrder(t, user.Id, "EPAYTESTMETHOD", PaymentProviderEpay, common.TopUpStatusPending)

	alreadyDone, err := RechargeEpay(order.TradeNo, "wxpay", "10.00", "127.0.0.1")
	require.NoError(t, err)
	assert.False(t, alreadyDone)

	reloaded := GetTopUpByTradeNo(order.TradeNo)
	require.NotNil(t, reloaded)
	assert.Equal(t, "wxpay", reloaded.PaymentMethod)
	assert.Equal(t, 2*500000, getUserQuotaForPaymentGuardTest(t, user.Id))
}

func TestRechargeEpayRejectsForeignAndNonPendingOrders(t *testing.T) {
	truncateTables(t)

	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500000
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	user := insertUserForPaymentGuardTest(t, 504, 7)

	t.Run("order from another payment provider", func(t *testing.T) {
		order := createEpayTestOrder(t, user.Id, "EPAYTESTSTRIPE", PaymentProviderStripe, common.TopUpStatusPending)
		_, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
		assert.ErrorIs(t, err, ErrPaymentMethodMismatch)
		assert.Equal(t, 7, getUserQuotaForPaymentGuardTest(t, user.Id))
	})

	t.Run("order that is not pending", func(t *testing.T) {
		order := createEpayTestOrder(t, user.Id, "EPAYTESTEXPIRED", PaymentProviderEpay, common.TopUpStatusExpired)
		_, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
		assert.ErrorIs(t, err, ErrTopUpStatusInvalid)
		assert.Equal(t, 7, getUserQuotaForPaymentGuardTest(t, user.Id))
	})

	t.Run("missing order", func(t *testing.T) {
		_, err := RechargeEpay("EPAYTESTMISSING", "alipay", "10.00", "127.0.0.1")
		assert.ErrorIs(t, err, ErrTopUpNotFound)
	})
}

func TestRechargeEpayRejectsQuotaOverflowBeforeCompletingOrder(t *testing.T) {
	truncateTables(t)

	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = float64(common.MaxWalletQuota + 1)
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	user := insertUserForPaymentGuardTest(t, 505, 3)
	order := createEpayTestOrder(t, user.Id, "EPAYTESTOVERFLOW", PaymentProviderEpay, common.TopUpStatusPending)

	_, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
	require.Error(t, err)
	assert.Equal(t, 3, getUserQuotaForPaymentGuardTest(t, user.Id))
	assert.Equal(t, common.TopUpStatusPending, getTopUpStatusForPaymentGuardTest(t, order.TradeNo))
}

func TestRechargeEpayEnforcesFinalWalletQuotaLimit(t *testing.T) {
	oldQuotaPerUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500000
	t.Cleanup(func() { common.QuotaPerUnit = oldQuotaPerUnit })

	testCases := []struct {
		name         string
		currentQuota int
		wantErr      bool
		wantQuota    int
		wantStatus   string
	}{
		{
			name:         "allows exact highest representable wallet balance",
			currentQuota: common.MaxWalletQuota - 1_000_000,
			wantQuota:    common.MaxWalletQuota,
			wantStatus:   common.TopUpStatusSuccess,
		},
		{
			name:         "rejects balance above wallet quota domain",
			currentQuota: common.MaxWalletQuota - 999_999,
			wantErr:      true,
			wantQuota:    common.MaxWalletQuota - 999_999,
			wantStatus:   common.TopUpStatusPending,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			truncateTables(t)
			user := insertUserForPaymentGuardTest(t, 506, tc.currentQuota)
			order := createEpayTestOrder(t, user.Id, "EPAYTESTWALLETLIMIT", PaymentProviderEpay, common.TopUpStatusPending)

			_, err := RechargeEpay(order.TradeNo, "alipay", "10.00", "127.0.0.1")
			if tc.wantErr {
				require.ErrorIs(t, err, ErrTopUpQuotaLimitExceeded)
			} else {
				require.NoError(t, err)
			}
			assert.Equal(t, tc.wantQuota, getUserQuotaForPaymentGuardTest(t, user.Id))
			assert.Equal(t, tc.wantStatus, getTopUpStatusForPaymentGuardTest(t, order.TradeNo))
		})
	}
}

// Use real database transactions for the same order units on the callback
// and manual paths; no payment provider is contacted.
func TestTopUpUnitsDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct {
		name common.DatabaseType
		env  string
	}{
		{common.DatabaseTypeSQLite, ""},
		{common.DatabaseTypeMySQL, "TEST_TOPUP_UNITS_MYSQL_DSN"},
		{common.DatabaseTypePostgreSQL, "TEST_TOPUP_UNITS_POSTGRES_DSN"},
	} {
		t.Run(string(dialect.name), func(t *testing.T) {
			var driver gorm.Dialector = sqlite.Open(":memory:")
			if dialect.env != "" {
				dsn := os.Getenv(dialect.env)
				if dsn == "" {
					t.Skip(dialect.env + " requires a dedicated empty test database")
				}
				switch dialect.name {
				case common.DatabaseTypeMySQL:
					driver = mysql.Open(dsn)
				case common.DatabaseTypePostgreSQL:
					driver = postgres.Open(dsn)
				}
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			conn, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, conn.Close()) })
			conn.SetMaxOpenConns(1)
			tables, err := db.Migrator().GetTables()
			require.NoError(t, err)
			require.Empty(t, tables, "the test requires an empty database")
			require.NoError(t, db.AutoMigrate(&User{}, &TopUp{}, &Log{}))

			oldDB, oldLogDB := DB, LOG_DB
			oldMainType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
			DB, LOG_DB = db, db
			common.SetDatabaseTypes(dialect.name, dialect.name)
			initCol()
			t.Cleanup(func() {
				DB, LOG_DB = oldDB, oldLogDB
				common.SetDatabaseTypes(oldMainType, oldLogType)
				initCol()
			})
			query := "SELECT version()"
			if dialect.name == common.DatabaseTypeSQLite {
				query = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Logf("database: %s", version)
			runTopUpUnitsCases(t)
		})
	}
}

func runTopUpUnitsCases(t *testing.T) {
	const unit = 500_000
	for i, tc := range []struct {
		name        string
		prefix      string
		provider    string
		method      string
		amount      int64
		money       float64
		base, bonus int
		current     int
		quotaUnit   float64
		credited    int
		wantErr     error
	}{
		{name: "creem raw quota", prefix: "ref_", provider: PaymentProviderCreem, method: PaymentMethodCreem, amount: unit, money: 9.99, credited: unit},
		{name: "stripe effective money", prefix: "stripe_", provider: PaymentProviderStripe, method: PaymentMethodStripe, amount: 2, money: 3.5, credited: 1_750_000},
		{name: "epay purchased units not paid yuan", prefix: "USR1NO", provider: PaymentProviderEpay, method: "alipay", amount: 2, money: 14.12, credited: 2 * unit},
		{name: "epay uses both recorded quota fields", prefix: "USR1NO", provider: PaymentProviderEpay, method: "wxpay", amount: 100, money: 100.004, base: 100 * unit, bonus: 5 * unit, quotaUnit: 900_000, credited: 105 * unit},
		{name: "waffo purchased units", prefix: "WAFFO", provider: PaymentProviderWaffo, method: PaymentMethodWaffo, amount: 3, money: 8, credited: 3 * unit},
		{name: "waffo pancake purchased units", prefix: "PANCAKE", provider: PaymentProviderWaffoPancake, method: PaymentMethodWaffoPancake, amount: 4, money: 9.99, credited: 4 * unit},
		{name: "legacy ref creem", prefix: "ref_", method: PaymentMethodCreem, amount: unit, money: 9.99, credited: unit},
		{name: "legacy ref stripe", prefix: "ref_", method: PaymentMethodStripe, amount: 2, money: 3.5, credited: 1_750_000},
		{name: "legacy epay with stripe method", prefix: "USR1NO", method: PaymentMethodStripe, amount: 2, money: 14, credited: 2 * unit},
		{name: "legacy epay with creem method", prefix: "USR1NO", method: PaymentMethodCreem, amount: 2, money: 14, credited: 2 * unit},
		{name: "ambiguous legacy ref", prefix: "ref_", amount: unit, money: 9.99, wantErr: ErrInvalidTopUpQuota},
		{name: "partial epay snapshot", prefix: "USR1NO", provider: PaymentProviderEpay, method: "alipay", amount: 100, money: 100, base: 100 * unit, wantErr: ErrInvalidTopUpQuota},
		{name: "zero creem quota", prefix: "ref_", provider: PaymentProviderCreem, method: PaymentMethodCreem, money: 9.99, wantErr: ErrInvalidTopUpQuota},
		{name: "creem conversion overflow", prefix: "ref_", provider: PaymentProviderCreem, method: PaymentMethodCreem, amount: int64(common.MaxWalletQuota) + 1, money: 9.99, wantErr: ErrInvalidTopUpQuota},
		{name: "creem wallet ceiling", prefix: "ref_", provider: PaymentProviderCreem, method: PaymentMethodCreem, amount: unit, money: 9.99, current: common.MaxWalletQuota - unit + 1, wantErr: ErrTopUpQuotaLimitExceeded},
		{name: "negative epay units and scaler", prefix: "USR1NO", provider: PaymentProviderEpay, method: "alipay", amount: -2, money: 14, quotaUnit: -unit, wantErr: ErrInvalidTopUpQuota},
		{name: "negative stripe money and scaler", prefix: "stripe_", provider: PaymentProviderStripe, method: PaymentMethodStripe, amount: 2, money: -3.5, quotaUnit: -unit, wantErr: ErrInvalidTopUpQuota},
		{name: "stripe nonfinite scaler", prefix: "stripe_", provider: PaymentProviderStripe, method: PaymentMethodStripe, amount: 2, money: 3.5, quotaUnit: math.NaN(), wantErr: ErrInvalidTopUpQuota},
		{name: "epay nonfinite scaler", prefix: "USR1NO", provider: PaymentProviderEpay, method: "alipay", amount: 2, money: 14, quotaUnit: math.Inf(1), wantErr: ErrInvalidTopUpQuota},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := common.QuotaPerUnit
			t.Cleanup(func() { common.QuotaPerUnit = old })
			common.QuotaPerUnit = unit
			if tc.quotaUnit != 0 {
				common.QuotaPerUnit = tc.quotaUnit
			}
			user := User{Username: fmt.Sprintf("topup-units-%d", i), AffCode: fmt.Sprintf("units%d", i), Quota: tc.current}
			require.NoError(t, DB.Create(&user).Error)
			order := TopUp{UserId: user.Id, TradeNo: fmt.Sprintf("%smanual_%d", tc.prefix, i),
				PaymentProvider: tc.provider, PaymentMethod: tc.method, Amount: tc.amount, Money: tc.money,
				BaseQuota: tc.base, BonusQuota: tc.bonus, Status: common.TopUpStatusPending}
			require.NoError(t, order.Insert())

			err := ManualCompleteTopUp(order.TradeNo, "127.0.0.1")
			if tc.wantErr != nil {
				require.ErrorIs(t, err, tc.wantErr)
				assert.Equal(t, tc.current, getUserQuotaForPaymentGuardTest(t, user.Id))
				saved := GetTopUpByTradeNo(order.TradeNo)
				require.NotNil(t, saved)
				assert.Equal(t, common.TopUpStatusPending, saved.Status)
				assert.Zero(t, saved.CompleteTime)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tc.current+tc.credited, getUserQuotaForPaymentGuardTest(t, user.Id))
			saved := GetTopUpByTradeNo(order.TradeNo)
			require.NotNil(t, saved)
			assert.Equal(t, common.TopUpStatusSuccess, saved.Status)
			assert.Positive(t, saved.CompleteTime)
			assert.Equal(t, tc.money, saved.Money)
			assert.Equal(t, tc.amount, saved.Amount)
			assert.Equal(t, tc.base, saved.BaseQuota)
			assert.Equal(t, tc.bonus, saved.BonusQuota)
			require.NoError(t, ManualCompleteTopUp(order.TradeNo, "127.0.0.1"))
			assert.Equal(t, tc.current+tc.credited, getUserQuotaForPaymentGuardTest(t, user.Id))

			if tc.provider == "" {
				return // The manual legacy inference never weakens callback provider guards.
			}
			callbackOrder := order
			callbackOrder.Id = 0
			callbackOrder.TradeNo = fmt.Sprintf("%scallback_%d", tc.prefix, i)
			require.NoError(t, callbackOrder.Insert())
			switch tc.provider {
			case PaymentProviderCreem:
				require.NoError(t, RechargeCreem(callbackOrder.TradeNo, "", "", "127.0.0.1"))
			case PaymentProviderStripe:
				require.NoError(t, Recharge(callbackOrder.TradeNo, "fixture", "127.0.0.1"))
			case PaymentProviderEpay:
				done, err := RechargeEpay(callbackOrder.TradeNo, tc.method, fmt.Sprintf("%.2f", tc.money), "127.0.0.1")
				require.NoError(t, err)
				assert.False(t, done)
			case PaymentProviderWaffo:
				require.NoError(t, RechargeWaffo(callbackOrder.TradeNo, "127.0.0.1"))
			case PaymentProviderWaffoPancake:
				require.NoError(t, RechargeWaffoPancake(callbackOrder.TradeNo))
			default:
				require.FailNow(t, "unknown fixture provider")
			}
			assert.Equal(t, tc.current+2*tc.credited, getUserQuotaForPaymentGuardTest(t, user.Id))
			assert.Equal(t, common.TopUpStatusSuccess, getTopUpStatusForPaymentGuardTest(t, callbackOrder.TradeNo))
			callbackSaved := GetTopUpByTradeNo(callbackOrder.TradeNo)
			require.NotNil(t, callbackSaved)
			assert.Equal(t, tc.money, callbackSaved.Money, "referral source remains the actual paid value")
			assert.Equal(t, tc.bonus, callbackSaved.BonusQuota)
		})
	}
}

func TestTopUpCreditedQuotaRejectsNonFiniteStripeMoney(t *testing.T) {
	for _, money := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		// Some stores cannot represent these values. Exercise conversion without
		// requiring a database to persist an invalid checkout.
		order := TopUp{PaymentProvider: PaymentProviderStripe, Money: money}
		quota, err := order.creditedQuota()
		require.ErrorIs(t, err, ErrInvalidTopUpQuota)
		assert.Zero(t, quota)
	}
}
