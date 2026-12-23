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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { UserInfoDialog } from '../dialogs/user-info-dialog'

afterEach(() => {
  vi.restoreAllMocks()
})

function user(id: number, email?: string) {
  return {
    data: {
      success: true,
      data: {
        id,
        username: `account-${id}`,
        display_name: 'Member',
        email,
        quota: 0,
        used_quota: 0,
        request_count: 4,
        group: 'default',
      },
    },
  }
}

function dialog(id: number, open = true) {
  return <UserInfoDialog userId={id} open={open} onOpenChange={() => {}} />
}

function show(id: number, open = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(dialog(id, open), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
}

it('shows the selected user email in full between their identity and balance', async () => {
  const long = 'support+long-user-name-on-mobile@long-name.example.test'
  const get = vi.spyOn(api, 'get').mockResolvedValue(user(31, `  ${long}  `))
  show(31)
  expect(await screen.findByText('account-31')).toBeVisible()
  expect(screen.getByText('User email address')).toBeVisible()
  const address = screen.getByText(long)
  expect(screen.getByText('Member')).toAppearBefore(address)
  expect(address).toAppearBefore(screen.getByText('Balance'))
  expect(get).toHaveBeenCalledTimes(1)
  expect(get.mock.calls[0][0]).toBe('/api/user/31')
})

it.each([undefined, ' ', ''])(
  'shows a dash for email %j and retains other fields',
  async (email) => {
    vi.spyOn(api, 'get').mockResolvedValue(user(8, email))
    show(8)
    expect(await screen.findByText('account-8')).toBeVisible()
    expect(screen.getByText('User email address')).toBeVisible()
    expect(screen.getByText('—')).toBeVisible()
    expect(screen.getByText('default')).toBeVisible()
  }
)

it('does not query a closed dialog or leave the previous address on a failed lookup', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce(user(12, 'member@example.test'))
    .mockResolvedValueOnce({
      data: { success: false, message: 'Not available' },
    })
  const view = show(12, false)
  expect(get).not.toHaveBeenCalled()
  view.rerender(dialog(12))
  expect(await screen.findByText('member@example.test')).toBeVisible()
  view.rerender(dialog(19))
  expect(screen.queryByText('member@example.test')).not.toBeInTheDocument()
  expect(await screen.findByText('No user information available')).toBeVisible()
  expect(screen.queryByText('member@example.test')).not.toBeInTheDocument()
})
