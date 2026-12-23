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
import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'
import { useAuthStore } from '@/stores/auth-store'

import { useConsoleFeatures } from '../use-console-features'

afterEach(() => {
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
})

function signIn(id: number) {
  useAuthStore.getState().auth.setBundle({
    user: { id, username: 'member', role: 1 },
    access_token: 'fixture',
    token_type: 'Bearer',
    access_expires_at: 2550000000,
    session: {
      sid: `local-${id}`,
      current: true,
      login_method: 'fixture',
      ip: '',
      user_agent: '',
      created_at: 1,
      last_active_at: 1,
      expires_at: 2550000000,
    },
  })
}

it('keeps navigation private, shares one request and drops the old link on account change', async () => {
  const redirect = vi.fn()
  const client = createAppQueryClient(redirect)
  const link = { name: 'Test group', number: '1234567', link: '' }
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({
      data: { success: true, data: { monitor_enabled: true, qq_group: link } },
    })
    .mockRejectedValueOnce({ response: { status: 500 } })
  const { result } = renderHook(
    () => [useConsoleFeatures(), useConsoleFeatures()],
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }
  )
  expect(get).not.toHaveBeenCalled()
  act(() => signIn(13))
  await waitFor(() => expect(result.current[1].qqGroup).toEqual(link))
  expect(result.current[0].monitorEnabled).toBe(true)
  expect(get).toHaveBeenCalledTimes(1)
  expect(get.mock.calls[0][0]).toEqual('/api/user/console-features')
  act(() => signIn(52))
  expect(result.current[0].qqGroup).toBeNull()
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(result.current[1].monitorEnabled).toBe(false)
  expect(redirect).not.toHaveBeenCalled()
  expect(get).toHaveBeenCalledTimes(2)
})
