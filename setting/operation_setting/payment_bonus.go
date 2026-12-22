package operation_setting

import (
	"regexp"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
)

const (
	TopUpBonusOptionKey = "payment_setting.topup_bonus"
	DefaultTopUpBonus   = `{"mode":"off","rules":[]}`
)

var invalidTopUpBonus = common.NewMessage("Invalid top-up bonus configuration")

// Validate JSON numbers without passing through float64. Bound the
// coefficient and exponent before doing any decimal arithmetic.
var topUpBonusNumber = regexp.MustCompile(`^(0|[1-9][0-9]{0,15})([.][0-9]{1,16})?([eE][+-]?[0-9]{1,2})?$`)

type TopUpBonusPolicy struct {
	Mode  string           `json:"mode"`
	Rules []TopUpBonusRule `json:"rules"`
}

type TopUpBonusRule struct {
	Amount common.RawMessage `json:"amount"`
	Value  common.RawMessage `json:"value"`
	amount decimal.Decimal
	value  decimal.Decimal
}

func ParseTopUpBonus(raw string) (TopUpBonusPolicy, error) {
	off := TopUpBonusPolicy{Mode: "off", Rules: []TopUpBonusRule{}}
	var fields map[string]common.RawMessage
	if len(raw) > 16_384 || common.UnmarshalJsonStr(raw, &fields) != nil || len(fields) != 2 {
		return off, invalidTopUpBonus
	}
	var mode string
	var rules []map[string]common.RawMessage
	if common.Unmarshal(fields["mode"], &mode) != nil || common.Unmarshal(fields["rules"], &rules) != nil || rules == nil || len(rules) > 50 {
		return off, invalidTopUpBonus
	}
	if (mode != "off" && mode != "fixed" && mode != "percent") || (mode != "off" && len(rules) == 0) {
		return off, invalidTopUpBonus
	}
	seen := make(map[int64]struct{}, len(rules))
	policy := TopUpBonusPolicy{Mode: mode, Rules: make([]TopUpBonusRule, 0, len(rules))}
	canFix, canPercent := true, true
	for _, rule := range rules {
		a, v := rule["amount"], rule["value"]
		if len(rule) != 2 || !topUpBonusNumber.Match(a) || !topUpBonusNumber.Match(v) {
			return off, invalidTopUpBonus
		}
		amount, err := decimal.NewFromString(string(a))
		value, valueErr := decimal.NewFromString(string(v))
		if err != nil || valueErr != nil || !amount.IsPositive() || !value.IsPositive() ||
			!amount.Equal(amount.Truncate(2)) || !value.Equal(value.Truncate(2)) || amount.GreaterThan(decimal.NewFromInt(1_000_000)) {
			return off, invalidTopUpBonus
		}
		cents := amount.Shift(2).IntPart()
		if _, exists := seen[cents]; exists {
			return off, invalidTopUpBonus
		}
		seen[cents] = struct{}{}
		canFix = canFix && !value.GreaterThan(amount)
		canPercent = canPercent && !value.GreaterThan(decimal.NewFromInt(100))
		policy.Rules = append(policy.Rules, TopUpBonusRule{Amount: a, Value: v, amount: amount, value: value})
	}
	// A disabled draft may retain rules from either enabled mode.
	if (mode == "fixed" && !canFix) || (mode == "percent" && !canPercent) || (mode == "off" && !canFix && !canPercent) {
		return off, invalidTopUpBonus
	}
	return policy, nil
}

// BonusCNY takes the exact amount sent to Epay, in yuan. A percent promotion
// uses just the greatest eligible threshold and rounds down to a cent.
func (p TopUpBonusPolicy) BonusCNY(paid decimal.Decimal) decimal.Decimal {
	switch p.Mode {
	case "fixed":
		for _, rule := range p.Rules {
			if paid.Equal(rule.amount) {
				return rule.value
			}
		}
	case "percent":
		var threshold, percent decimal.Decimal
		for _, rule := range p.Rules {
			if paid.GreaterThanOrEqual(rule.amount) && rule.amount.GreaterThan(threshold) {
				threshold, percent = rule.amount, rule.value
			}
		}
		return paid.Mul(percent.Shift(-2)).Truncate(2)
	}
	return decimal.Zero
}
