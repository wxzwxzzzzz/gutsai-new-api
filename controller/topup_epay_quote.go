package controller

import (
	"math"
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
)

type epayTopUpQuote struct {
	storedAmount    int64
	money           float64
	payMoney        string
	baseQuota       int
	bonusQuota      int
	bonusDiscounted bool
}

// quoteEpayTopUp is shared by the quote and checkout handlers. Keep the
// legacy request, wallet base credit, and price/discount calculation; only
// the optional bonus is calculated from the exact two-decimal charge.
func quoteEpayTopUp(amount int64, userID int) (epayTopUpQuote, error) {
	q := epayTopUpQuote{storedAmount: amount}
	common.OptionMapRWMutex.RLock()
	quotaPerUnit := common.QuotaPerUnit
	display := operation_setting.GetQuotaDisplayType()
	price, exchange := operation_setting.Price, operation_setting.USDExchangeRate
	discount := operation_setting.GetPaymentSetting().AmountDiscount[int(amount)]
	bonusRaw := common.OptionMap[operation_setting.TopUpBonusOptionKey]
	bonusEnabled := display == operation_setting.QuotaDisplayTypeCNY && isEpayTopUpEnabled()
	if quotaPerUnit <= 0 || math.IsNaN(quotaPerUnit) || math.IsInf(quotaPerUnit, 0) {
		common.OptionMapRWMutex.RUnlock()
		return q, common.NewMessage("Invalid top-up amount")
	}
	minimum := getMinTopup()
	baseQuota, err := validateTopUpQuota(amount)
	common.OptionMapRWMutex.RUnlock()
	switch {
	case amount < minimum:
		return q, common.NewMessage("Top-up amount cannot be less than {{min}}", map[string]any{"min": minimum})
	case err != nil:
		return q, err
	}
	q.baseQuota = baseQuota

	group, err := model.GetUserGroup(userID, true)
	if err != nil {
		return q, common.NewMessage("Failed to get the user group")
	}

	dAmount := decimal.NewFromInt(amount)
	dQuotaPerUnit := decimal.NewFromFloat(quotaPerUnit)
	if display == operation_setting.QuotaDisplayTypeTokens {
		dAmount = dAmount.Div(dQuotaPerUnit)
		q.storedAmount = dAmount.IntPart()
	}
	ratio := common.GetTopupGroupRatio(group)
	if ratio == 0 {
		ratio = 1
	}
	if !(discount > 0) {
		discount = 1
	}
	if price <= 0 || ratio <= 0 || math.IsNaN(price) || math.IsNaN(ratio) || math.IsInf(price, 0) || math.IsInf(ratio, 0) || math.IsInf(discount, 0) {
		return q, common.NewMessage("Invalid top-up amount")
	}
	q.money = dAmount.Mul(decimal.NewFromFloat(price)).Mul(decimal.NewFromFloat(ratio)).
		Mul(decimal.NewFromFloat(discount)).InexactFloat64()
	if math.IsInf(q.money, 0) {
		return q, common.NewMessage("Invalid top-up amount")
	}
	if q.money < 0.01 {
		return q, common.NewMessage("Payment amount is too low")
	}
	q.payMoney = strconv.FormatFloat(q.money, 'f', 2, 64)

	if bonusEnabled && bonusRaw != "" && bonusRaw != operation_setting.DefaultTopUpBonus {
		bonus, err := operation_setting.ParseTopUpBonus(bonusRaw)
		if err == nil && bonus.Mode != "off" {
			if discount != 1 {
				q.bonusDiscounted = true
			} else if exchange > 0 && !math.IsInf(exchange, 0) {
				paid, err := decimal.NewFromString(q.payMoney)
				if err != nil {
					return q, common.NewMessage("Invalid top-up amount")
				}
				bonusCNY := bonus.BonusCNY(paid)
				q.bonusQuota, err = common.WalletQuotaFromDecimalStrict(
					bonusCNY.Mul(dQuotaPerUnit).DivRound(decimal.NewFromFloat(exchange), 0),
				)
				if err != nil || q.bonusQuota < 0 {
					return q, model.ErrInvalidTopUpQuota
				}
			}
		}
	}

	total, err := model.EpayTotalTopUpQuota(q.baseQuota, q.bonusQuota)
	if err != nil {
		return q, err
	}
	if err := model.ValidateTopUpQuotaCapacity(userID, total); err != nil {
		return q, err
	}
	return q, nil
}

func (q epayTopUpQuote) matchesExpectations(req EpayRequest) (bool, error) {
	// Raw fields distinguish legacy clients (absent) from a malformed null.
	if len(req.ExpectedBonusQuota) != 0 {
		var expected *int
		if common.Unmarshal(req.ExpectedBonusQuota, &expected) != nil || expected == nil || *expected < 0 || *expected > common.MaxWalletQuota {
			return false, common.NewMessage("Invalid parameters")
		}
		if *expected != q.bonusQuota {
			return false, nil
		}
	}
	if len(req.ExpectedPayMoney) != 0 {
		var expected *string
		if common.Unmarshal(req.ExpectedPayMoney, &expected) != nil || expected == nil {
			return false, common.NewMessage("Invalid parameters")
		}
		if *expected != q.payMoney {
			return false, nil
		}
	}
	return true, nil
}
