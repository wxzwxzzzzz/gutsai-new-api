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
import { act, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import fr from '@/i18n/locales/fr.json'
import ja from '@/i18n/locales/ja.json'
import ru from '@/i18n/locales/ru.json'
import viLocale from '@/i18n/locales/vi.json'
import zhTW from '@/i18n/locales/zh-TW.json'
import zhCN from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { BillingHistoryDialog } from '../components/dialogs/billing-history-dialog'

const archived = {
  id: 1,
  user_id: 7,
  trade_no: 'archived-order',
  payment_method: 'alipay',
  payment_provider: 'sub2api_archive',
  status: 'success',
  amount: 1200,
  money: 895.25,
  create_time: 1700000000,
  complete_time: 1700000075,
}

afterEach(() => {
  useAuthStore.getState().auth.setUser(null)
})

async function showRecord(fields: Partial<typeof archived>, role = 10) {
  const record = { ...archived, ...fields }
  useAuthStore.getState().auth.setUser({ id: 7, username: 'viewer', role })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items: [record], total: 1 } },
  })
  const i18n = createInstance()
  await i18n.init({
    lng: 'zhCN',
    fallbackLng: 'en',
    nsSeparator: false,
    resources: { zhCN, zhTW, en, fr, ru, ja, vi: viLocale },
  })
  render(
    <I18nextProvider i18n={i18n}>
      <BillingHistoryDialog open onOpenChange={vi.fn()} />
    </I18nextProvider>
  )
  await screen.findByText(record.trade_no)
  return i18n
}

it('shows the archived face value and payment without conversion or an inferred currency', async () => {
  await showRecord({})
  expect(screen.getByText('旧站充值')).toBeVisible()
  expect(screen.getByText('面值')).toBeVisible()
  expect(screen.getByText('1,200')).toBeVisible()
  expect(screen.getByText('实付金额')).toBeVisible()
  expect(screen.getByText('895.25')).toBeVisible()
  expect(screen.getByText('币种未记录')).toBeVisible()
  expect(screen.getByText(/创建时间/)).toBeVisible()
  expect(screen.getByText(/完成时间/)).toBeVisible()
  expect(screen.queryByRole('button', { name: '补单' })).not.toBeInTheDocument()
})

it.each([
  ['failed', '未完成（失败或已取消）'],
  ['expired', '已过期'],
  ['pending', '待确认'],
  ['unrecognized', '未知'],
])(
  'keeps archived %s read-only and distinguishes the order amount from a payment',
  async (status, label) => {
    await showRecord({ status, complete_time: 0 })
    expect(screen.getByText(label)).toBeVisible()
    expect(screen.getByText('订单金额')).toBeVisible()
    expect(screen.getByText('895.25')).toBeVisible()
    expect(screen.queryByText('实付金额')).not.toBeInTheDocument()
    expect(screen.queryByText(/完成时间/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '补单' })
    ).not.toBeInTheDocument()
  }
)

it.each([
  ['failed', '失败'],
  ['unknown', '未知'],
  ['constructor', '未知'],
])(
  'shows native %s without a pending badge or completion action',
  async (status, label) => {
    await showRecord({ payment_provider: 'epay', status })
    expect(screen.getByText(label)).toBeVisible()
    expect(screen.queryByText('待确认')).not.toBeInTheDocument()
    expect(screen.queryByText('旧站充值')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '补单' })
    ).not.toBeInTheDocument()
  }
)

it('keeps the native pending action for an administrator', async () => {
  await showRecord({ payment_provider: 'epay', status: 'pending' })
  expect(screen.getByRole('button', { name: '补单' })).toBeEnabled()
  expect(screen.getByText('支付')).toBeVisible()
})

it('keeps the native pending action hidden from the customer', async () => {
  await showRecord({ payment_provider: 'epay', status: 'pending' }, 1)
  expect(screen.queryByRole('button', { name: '补单' })).not.toBeInTheDocument()
})

it('allows an archived long trade number to wrap alongside the status on a phone', async () => {
  const trade_no = `archive-${'8'.repeat(80)}`
  await showRecord({ trade_no, status: 'failed' })
  expect(screen.getByText(trade_no)).toHaveClass('break-all')
  expect(screen.getByText(trade_no)).not.toHaveClass('truncate')
})

it('keeps original amounts across interface language changes and falls back for an invalid language', async () => {
  const i18n = await showRecord({ money: 12.3456 })
  for (const [language, amount] of [
    ['zhCN', '12.3456'],
    ['zhTW', '12.3456'],
    ['en', '12.3456'],
    ['fr', '12,3456'],
    ['ru', '12,3456'],
    ['ja', '12.3456'],
    ['vi', '12,3456'],
    ['invalid_language', '12.3456'],
  ]) {
    await act(() => i18n.changeLanguage(language))
    expect(screen.getByText(amount)).toBeVisible()
    expect(screen.getByText(i18n.t('Legacy top-up'))).toBeVisible()
  }
})
