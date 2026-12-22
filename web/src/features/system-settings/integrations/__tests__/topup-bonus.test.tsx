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
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { PaymentFixture } from './payment-fixture'

const fixed = '{"mode":"fixed","rules":[{"amount":100,"value":5}]}'

afterEach(() => vi.restoreAllMocks())

it('fills the example without enabling it and switches to the same JSON draft', async () => {
  render(<PaymentFixture />)
  const user = userEvent.setup()
  const fill = screen.getByRole('button', { name: 'Fill example' })
  fill.focus()
  await user.keyboard('{Enter}')
  expect(
    screen.getByRole('combobox', { name: 'Top-up bonus' })
  ).toHaveTextContent('Off')
  expect(screen.getAllByLabelText('Payment threshold (CNY)')).toHaveLength(2)
  await user.click(
    screen.getByRole('button', { name: 'Top-up bonus · JSON Editor' })
  )
  const editor = screen.getByRole('textbox', { name: 'Top-up bonus' })
  expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual({
    mode: 'off',
    rules: [
      { amount: 100, value: 5 },
      { amount: 200, value: 12 },
    ],
  })
  fireEvent.input(editor, { target: { value: fixed } })
  await user.click(
    screen.getByRole('button', { name: 'Top-up bonus · Visual Editor' })
  )
  expect(screen.getByLabelText('Bonus (CNY)')).toHaveValue(5)
})

it('saves only edited bonus rows and removes the last saved tier after switching off', async () => {
  const request = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const { unmount } = render(
    <PaymentFixture TopupBonus={fixed} AmountDiscount='{"50":0.92}' />
  )
  const user = userEvent.setup()
  const amount = screen.getByLabelText('Bonus (CNY)')
  await user.clear(amount)
  await user.type(amount, '6.25')
  await user.click(screen.getByRole('button', { name: 'Save all settings' }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(request.mock.calls[0][1]).toMatchObject({
    key: 'payment_setting.topup_bonus',
  })
  const saved = (request.mock.calls[0][1] as { value: string }).value
  expect(JSON.parse(saved)).toEqual({
    mode: 'fixed',
    rules: [{ amount: 100, value: 6.25 }],
  })
  unmount()
  render(<PaymentFixture TopupBonus={saved} />)
  expect(screen.getByLabelText('Bonus (CNY)')).toHaveValue(6.25)
  await user.click(screen.getByRole('combobox', { name: 'Top-up bonus' }))
  await user.click(screen.getByRole('option', { name: 'Off' }))
  await user.click(screen.getByRole('button', { name: 'Delete rule' }))
  await user.click(screen.getByRole('button', { name: 'Save all settings' }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(
    JSON.parse((request.mock.calls[1][1] as { value: string }).value)
  ).toEqual({ mode: 'off', rules: [] })
})

it('marks an excessive percentage invalid and blocks saving until corrected', async () => {
  const request = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  render(<PaymentFixture TopupBonus={fixed} />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('combobox', { name: 'Top-up bonus' }))
  await user.click(screen.getByRole('option', { name: 'Percentage bonus' }))
  const rate = screen.getByLabelText('Bonus rate (%)')
  fireEvent.change(rate, { target: { value: '100.01' } })
  expect(rate).toHaveAttribute('aria-invalid', 'true')
  await user.click(screen.getByRole('button', { name: 'Save all settings' }))
  expect(
    await screen.findByText('The bonus rate cannot exceed 100%.')
  ).toBeVisible()
  expect(request).not.toHaveBeenCalled()
  fireEvent.change(rate, { target: { value: '5' } })
  await user.click(screen.getByRole('button', { name: 'Save all settings' }))
  await waitFor(() => expect(request).toHaveBeenCalledOnce())
})

it('preserves malformed JSON for correction instead of silently resetting to off', async () => {
  const request = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  render(<PaymentFixture TopupBonus='{' />)
  const user = userEvent.setup()
  expect(screen.getByRole('textbox', { name: 'Top-up bonus' })).toHaveValue('{')
  expect(
    screen.getByRole('button', { name: 'Top-up bonus · Visual Editor' })
  ).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Save all settings' }))
  expect(
    await screen.findByText('Invalid top-up bonus configuration')
  ).toBeVisible()
  expect(request).not.toHaveBeenCalled()
})
