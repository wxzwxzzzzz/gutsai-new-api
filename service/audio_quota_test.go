package service

import (
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	hosttypes "github.com/QuantumNous/new-api/types"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestAudioPerRequestSettlement(t *testing.T) {
	truncate(t)
	oldUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500_000
	t.Cleanup(func() { common.QuotaPerUnit = oldUnit })
	const id = 977
	const initial = 20_000
	const charge = 7_500 // 0.02 USD per request × 500,000 quota/USD × 0.75 group ratio
	seedUser(t, id, initial)
	seedToken(t, id, id, "audio-flat", initial)
	seedChannel(t, id)
	ctx := newBillingTestContext(t)
	info := &relaycommon.RelayInfo{
		UserId: id, TokenId: id, TokenKey: "audio-flat", ChannelMeta: &relaycommon.ChannelMeta{ChannelId: id},
		OriginModelName: "tts-1", StartTime: time.Now(),
		PriceData: hosttypes.PriceData{UsePrice: true, ModelPrice: 0.02, GroupRatioInfo: hosttypes.GroupRatioInfo{GroupRatio: 0.75}},
	}
	info.UserSetting.BillingPreference = "wallet_only"
	info.UserSetting.QuotaWarningEnabled = common.GetPointer(false)
	require.Nil(t, PreConsumeBilling(ctx, charge, info))
	usage := &dto.Usage{CompletionTokens: 17, TotalTokens: 17}
	usage.CompletionTokenDetails.AudioTokens = 17
	PostAudioConsumeQuota(ctx, info, usage, nil)
	assert.Equal(t, initial-charge, getUserQuota(t, id))
	assert.Equal(t, charge, getTokenUsedQuota(t, id))
	assert.EqualValues(t, charge, getChannelUsedQuota(t, id))
	log := getLastLog(t)
	require.NotNil(t, log)
	assert.Equal(t, charge, log.Quota)
}
