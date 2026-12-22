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
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { usePayment } from '../use-payment'

const offer = {
  message: 'success',
  data: '100.00',
  base_quota: 50000000,
  bonus_quota: 2500000,
}

function pendingQuote() {
  let resolve!: (result: { data: typeof offer }) => void
  const promise = new Promise<{ data: typeof offer }>((done) => {
    resolve = done
  })
  return { resolve, promise }
}

afterEach(() => vi.restoreAllMocks())

it('discards a late Epay quote after the amount changes', async () => {
  const first = pendingQuote()
  vi.spyOn(api, 'post')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ data: { message: 'success', data: '200.00' } })
  const { result } = renderHook(usePayment)
  let old: Promise<number>
  act(() => {
    old = result.current.calculatePaymentAmount(100, 'alipay')
  })
  await act(async () => {
    await result.current.calculatePaymentAmount(200, 'alipay')
    first.resolve({ data: offer })
    expect(await old).toBe(0)
  })
  expect(result.current.amount).toBe(200)
  expect(result.current.quote?.bonus_quota).toBe(0)
})

it('clears bonus and payment immediately on a method change and ignores bonus fields from Stripe', async () => {
  const next = pendingQuote()
  vi.spyOn(api, 'post')
    .mockResolvedValueOnce({ data: offer })
    .mockReturnValueOnce(next.promise)
  const { result } = renderHook(usePayment)
  await act(async () => {
    await result.current.calculatePaymentAmount(100, 'alipay')
  })
  expect(result.current.quote?.bonus_quota).toBe(2500000)
  let pending: Promise<number>
  act(() => {
    pending = result.current.calculatePaymentAmount(100, 'stripe')
  })
  expect(result.current.quote).toBeNull()
  expect(result.current.calculating).toBe(true)
  await act(async () => {
    next.resolve({ data: offer })
    await pending
  })
  expect(result.current.quote?.bonus_quota).toBe(0)
})

it.each([
  offer,
  { message: 'success', data: '100.00', bonus_quota: undefined },
])(
  'submits the original money string and expected bonus ($bonus_quota) only for the matching Epay quote',
  async (response) => {
    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValueOnce({ data: response })
      .mockResolvedValueOnce({
        data: { message: 'error', data: 'Quote changed' },
      })
    const { result } = renderHook(usePayment)
    await act(async () => {
      await result.current.calculatePaymentAmount(100, 'alipay')
    })
    await act(async () => {
      expect(await result.current.processPayment(200, 'alipay')).toBe(false)
      expect(await result.current.processPayment(100, 'wxpay')).toBe(false)
      expect(await result.current.processPayment(100, 'alipay')).toBe(false)
    })
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenLastCalledWith(
      '/api/user/pay',
      {
        amount: 100,
        payment_method: 'alipay',
        expected_pay_money: '100.00',
        expected_bonus_quota: response.bonus_quota ?? 0,
      },
      expect.anything()
    )
    expect(result.current.quote).toBeNull()
  }
)

it.each([
  { message: 'error', data: '10' },
  { ...offer, data: '100abc' },
  { ...offer, bonus_quota: -5 },
  { ...offer, base_quota: undefined },
  { ...offer, base_quota: Number.MAX_SAFE_INTEGER },
])('blocks payment after an invalid quote %j', async (response) => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: response })
  const { result } = renderHook(usePayment)
  await act(async () => {
    expect(await result.current.calculatePaymentAmount(100, 'alipay')).toBe(0)
  })
  await act(async () => {
    expect(await result.current.processPayment(100, 'alipay')).toBe(false)
  })
  expect(post).toHaveBeenCalledTimes(1)
})

it('keeps Stripe payment parameters independent of Epay expectations', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce({ data: offer })
    .mockResolvedValueOnce({
      data: {
        message: 'success',
        data: { pay_link: 'https://example.invalid' },
      },
    })
  vi.spyOn(window, 'open').mockReturnValue(null)
  const { result } = renderHook(usePayment)
  await act(async () => {
    await result.current.calculatePaymentAmount(100, 'stripe')
  })
  await act(async () => {
    expect(await result.current.processPayment(100, 'stripe')).toBe(true)
  })
  expect(post).toHaveBeenLastCalledWith(
    '/api/user/stripe/pay',
    { amount: 100, payment_method: 'stripe' },
    expect.anything()
  )
})

it('passes the returned Epay form to the browser after a successful quote and order', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce({ data: offer })
    .mockResolvedValueOnce({
      data: {
        message: 'success',
        url: 'https://example.invalid/pay',
        data: { trade_no: 'DEMO-ORDER', money: '100.00' },
      },
    })
  const form = vi
    .spyOn(HTMLFormElement.prototype, 'submit')
    .mockImplementation(function (this: HTMLFormElement) {
      expect(this.action).toBe('https://example.invalid/pay')
      expect(Object.fromEntries(new FormData(this))).toEqual({
        trade_no: 'DEMO-ORDER',
        money: '100.00',
      })
    })
  const { result } = renderHook(usePayment)
  await act(async () => {
    await result.current.calculatePaymentAmount(100, 'wxpay')
  })
  await act(async () => {
    expect(await result.current.processPayment(100, 'wxpay')).toBe(true)
  })
  expect(post).toHaveBeenCalledTimes(2)
  expect(form).toHaveBeenCalledOnce()
})

it('clears a previous quote when the amount is cleared without posting zero', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: offer })
  const { result } = renderHook(usePayment)
  await act(async () => {
    await result.current.calculatePaymentAmount(100, 'wxpay')
  })
  await act(async () => {
    await result.current.calculatePaymentAmount(0, 'wxpay')
  })
  expect(result.current.quote).toBeNull()
  expect(post).toHaveBeenCalledOnce()
})
