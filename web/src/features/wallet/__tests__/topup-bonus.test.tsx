/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { PaymentConfirmDialog } from '../components/dialogs/payment-confirm-dialog'
import { TopupBonusPreview, TopupBonusRules } from '../components/topup-bonus'
import type { PaymentQuote, TopupBonus } from '../types'

const quote: PaymentQuote = {
  topupAmount: 100,
  paymentType: 'wxpay',
  epay: true,
  money: '90.50',
  base_quota: 50000000,
  bonus_quota: 2500000,
}
const bonus: TopupBonus = {
  mode: 'percent',
  rules: [
    { amount: 200, value: 3 },
    { amount: 100, value: 5 },
  ],
}

beforeEach(() =>
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG, quotaDisplayType: 'CNY' },
  })
)
afterEach(() =>
  useSystemConfigStore
    .getState()
    .setConfig({ currency: DEFAULT_CURRENCY_CONFIG })
)

it('shows tiers in threshold order before a quote, even when the second rate is lower', () => {
  render(<TopupBonusRules bonus={bonus} />)
  expect(screen.getByText('Epay bonus tiers')).toBeVisible()
  const rows = screen.getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('≥ ¥100 → +5%')
  expect(rows[1]).toHaveTextContent('≥ ¥200 → +3%')
  expect(screen.queryByText('Estimated credit')).not.toBeInTheDocument()
})

it('removes the credit when a new quote excludes the bonus due to discount', () => {
  const view = render(<TopupBonusPreview quote={quote} />)
  expect(screen.getByText('¥105')).toBeVisible()
  view.rerender(
    <TopupBonusPreview
      quote={{ ...quote, bonus_quota: 0, bonus_ineligible_reason: 'discount' }}
    />
  )
  expect(screen.getByRole('status')).toHaveTextContent(
    'The discount takes priority.'
  )
  expect(screen.queryByText('¥105')).not.toBeInTheDocument()
})

it('uses the server quote instead of the preset discount in the confirmation', () => {
  render(
    <PaymentConfirmDialog
      open
      onOpenChange={vi.fn()}
      onConfirm={vi.fn()}
      quote={quote}
      paymentAmount={90.5}
      topupAmount={100}
      paymentMethod={{ type: 'wxpay', name: 'WeChat' }}
      discountRate={0.9}
      calculating={false}
      processing={false}
    />
  )
  const dialog = within(screen.getByRole('alertdialog'))
  expect(dialog.getByText('¥90.5')).toBeVisible()
  expect(dialog.getByText('+¥5')).toBeVisible()
  expect(dialog.getByText('¥105')).toBeVisible()
  expect(dialog.queryByText('You save')).not.toBeInTheDocument()
})

it('hides tiers and predictions outside CNY', () => {
  useSystemConfigStore
    .getState()
    .setConfig({ currency: DEFAULT_CURRENCY_CONFIG })
  render(
    <>
      <TopupBonusRules bonus={bonus} />
      <TopupBonusPreview quote={quote} />
    </>
  )
  expect(screen.queryByText('Epay bonus tiers')).not.toBeInTheDocument()
  expect(screen.queryByText('Estimated credit')).not.toBeInTheDocument()
})

it('hides a retained draft when off and never promotes a Stripe quote', () => {
  render(
    <>
      <TopupBonusRules bonus={{ ...bonus, mode: 'off' }} />
      <TopupBonusPreview
        quote={{ ...quote, epay: false, paymentType: 'stripe' }}
      />
    </>
  )
  expect(screen.queryByText('Epay bonus tiers')).not.toBeInTheDocument()
  expect(screen.queryByText('Estimated credit')).not.toBeInTheDocument()
})
