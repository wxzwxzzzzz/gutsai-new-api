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
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'
import { STATUS_QUERY_KEY } from '@/lib/status-query'

import { useNotifications } from '../use-notifications'

let client: QueryClient

function Wrapper(props: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  )
}

beforeEach(() => {
  client = createAppQueryClient()
  localStorage.clear()
  const status = {
    announcements_enabled: true,
    announcements: [
      { id: 22, content: 'Scheduled', publishDate: '2099-01-01T00:00:00Z' },
      ...Array.from({ length: 21 }, (_, index) => ({
        id: 21 - index,
        content: `Update ${21 - index}`,
        publishDate: '2025-01-01T00:00:00Z',
      })),
    ],
  }
  client.setQueryData(STATUS_QUERY_KEY, status)
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data: url === '/api/notice' ? 'Maintenance' : status,
    },
  }))
  vi.spyOn(api, 'post').mockResolvedValue({ data: { success: true } })
})

afterEach(() => {
  client.clear()
  localStorage.clear()
})

test('the public timeline includes older entries beyond the first twenty but not future posts from a stale snapshot', () => {
  const { result } = renderHook(useNotifications, { wrapper: Wrapper })
  expect(result.current.announcements).toHaveLength(21)
  expect(result.current.announcements.at(-1)?.content).toBe('Update 1')
  expect(result.current.announcements[0]?.content).toBe('Update 21')
})

test('opening the public bell does not read account data, record a receipt or persist a shared read marker', async () => {
  const { result } = renderHook(useNotifications, { wrapper: Wrapper })
  await waitFor(() => expect(result.current.notice).toBe('Maintenance'))
  act(() => result.current.openPopover('announcements'))
  expect(result.current.popoverOpen).toBe(true)
  expect(result.current.activeTab).toBe('announcements')
  expect(localStorage.getItem('notification-storage')).toBeNull()
  expect(result.current.unreadCount).toBe(0)
  expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).not.toContain(
    '/api/user/announcements'
  )
  expect(api.post).not.toHaveBeenCalled()
})
