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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { Users } from '../../index'

const label = 'Max concurrent requests'
const account = {
  id: 2,
  username: 'custom-user',
  display_name: '',
  role: 1,
  status: 1,
  quota: 0,
  used_quota: 0,
  request_count: 0,
  group: 'default',
  request_queue_concurrency: 7,
}

async function renderUsers() {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  useAuthStore.getState().auth.setUser({ id: 1, username: 'admin', role: 100 })
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    switch (url) {
      case '/api/group/':
        return { data: { success: true, data: ['default'] } }
      case '/api/authz/catalog':
        return { data: { success: true, data: { resources: [], roles: [] } } }
      case '/api/user/2':
        return {
          data: {
            success: true,
            data: { ...account, request_queue_concurrency: 6 },
          },
        }
      case '/api/user/': {
        const items = [
          account,
          {
            ...account,
            id: 3,
            username: 'default-user',
            request_queue_concurrency: 0,
          },
        ]
        return { data: { success: true, data: { items, total: items.length } } }
      }
      default:
        throw new Error(`Unexpected GET ${url}`)
    }
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const users = createRoute({
    getParentRoute: () => auth,
    path: 'users/',
    component: Users,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([users])]),
    history: createMemoryHistory({ initialEntries: ['/users/'] }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>
  )
  await screen.findByText(account.username)
  return userEvent.setup()
}

const customRow = () => within(screen.getByRole('row', { name: /custom-user/ }))
const save = () => screen.getByRole('button', { name: 'Save changes' })

afterEach(() => {
  useAuthStore.getState().auth.reset()
  localStorage.clear()
})

it('distinguishes a custom request limit from the system default in the user list', async () => {
  await renderUsers()
  expect(screen.getByRole('columnheader', { name: label })).toBeVisible()
  expect(customRow().getByRole('cell', { name: '7' })).toBeVisible()
  const inherited = within(screen.getByRole('row', { name: /default-user/ }))
  expect(inherited.getByRole('cell', { name: 'System default' })).toBeVisible()
})

it('localizes the limit and inherited value on mobile user cards when the language changes', async () => {
  const original = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...original(query),
    matches: query.includes('max-width'),
  }))
  await renderUsers()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.getAllByText(label)).toHaveLength(2)
  expect(screen.getByText('System default')).toBeVisible()
  i18next.addResourceBundle('zhCN', 'translation', zh.translation)
  try {
    await act(async () => {
      await i18next.changeLanguage('zhCN')
    })
    expect(screen.getAllByText('最大请求并发')).toHaveLength(2)
    expect(screen.getByText('7')).toBeVisible()
    expect(screen.getByText('系统默认')).toBeVisible()
  } finally {
    await act(async () => {
      await i18next.changeLanguage('en')
    })
    i18next.removeResourceBundle('zhCN', 'translation')
  }
})

it.each([0, 32])(
  'starts with inheritance and creates a user with a numeric limit of %i',
  async (limit) => {
    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { success: true } })
    const user = await renderUsers()
    await user.click(screen.getByRole('button', { name: 'Add User' }))
    const input = await screen.findByRole('spinbutton', { name: label })
    expect(input).toHaveValue(0)
    expect(input).toHaveAccessibleDescription(/all API keys and models/i)
    expect(input).toHaveAccessibleDescription(
      /system queue and resource limits/i
    )
    await user.type(screen.getByLabelText('Username'), 'new-user')
    await user.type(screen.getByLabelText('Password'), 'test-only-password')
    if (limit !== 0) {
      await user.clear(input)
      await user.type(input, String(limit))
    }
    await user.click(save())
    await waitFor(() =>
      expect(post).toHaveBeenCalledExactlyOnceWith(
        '/api/user/',
        expect.objectContaining({
          username: 'new-user',
          request_queue_concurrency: limit,
        }),
        {}
      )
    )
  }
)

it('loads the current limit on edit and sends an explicit zero to restore inheritance', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = await renderUsers()
  await user.click(customRow().getByRole('button', { name: 'Edit' }))
  const input = await screen.findByRole('spinbutton', { name: label })
  await waitFor(() => expect(input).toHaveValue(6))
  await user.clear(input)
  await user.type(input, '0')
  expect(input).toHaveValue(0)
  await user.click(save())
  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(
      '/api/user/',
      expect.objectContaining({ id: 2, request_queue_concurrency: 0 }),
      {}
    )
  )
})

it('blocks empty, fractional and out-of-range limits until corrected to a valid integer', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = await renderUsers()
  await user.click(customRow().getByRole('button', { name: 'Edit' }))
  const input = await screen.findByRole('spinbutton', { name: label })
  await waitFor(() => expect(input).toHaveValue(6))
  for (const value of ['', '-1', '1.5', '33']) {
    await user.clear(input)
    if (value) await user.type(input, value)
    await user.click(save())
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(input).toHaveAccessibleDescription(
      /Enter a whole number from 0 to 32/
    )
    expect(put).not.toHaveBeenCalled()
  }
  await user.clear(input)
  await user.type(input, '1')
  await waitFor(() => expect(input).toBeValid())
  await user.click(save())
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(
      '/api/user/',
      expect.objectContaining({ request_queue_concurrency: 1 }),
      {}
    )
  )
})
