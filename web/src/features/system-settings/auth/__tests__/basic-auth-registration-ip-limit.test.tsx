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
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { api } from '@/lib/api'

import type { UpdateOptionRequest } from '../../types'
import { AuthSettings } from '../index'

const label = 'One registration per IP'
const optionKey = 'RegistrationIPLimitEnabled'
const endpoint = '/api/option/'
const clients: QueryClient[] = []

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  toast.dismiss()
  clients.splice(0).forEach((client) => client.clear())
})

function mockOptionAPI(initialValue?: string) {
  const options = new Map<string, string>()
  if (initialValue !== undefined) options.set(optionKey, initialValue)
  const get = vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: {
      success: true,
      data: [...options].map(([key, value]) => ({ key, value })),
    },
  }))
  const put = vi.spyOn(api, 'put').mockImplementation(async (_url, body) => {
    const update = body as UpdateOptionRequest
    options.set(update.key, String(update.value))
    return { data: { success: true } }
  })
  return { get, put }
}

async function openBasicAuthentication() {
  const root = createRootRoute()
  const authenticated = createRoute({
    getParentRoute: () => root,
    id: '_authenticated',
  })
  const route = createRoute({
    getParentRoute: () => authenticated,
    path: 'system-settings/auth/$section',
    component: AuthSettings,
  })
  const router = createRouter({
    routeTree: root.addChildren([authenticated.addChildren([route])]),
    history: createMemoryHistory({
      initialEntries: ['/system-settings/auth/basic-auth'],
    }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  clients.push(client)
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  )
  await screen.findByRole('switch', { name: 'Registration Enabled' })
}

it('shows the new server default on and saves another option without rewriting the policy', async () => {
  const { get, put } = mockOptionAPI('true')
  const user = userEvent.setup()
  await openBasicAuthentication()

  const limit = screen.getByRole('switch', { name: label })
  expect(limit).toBeChecked()
  expect(limit).toHaveAccessibleDescription(
    'Allow only one self-service registration per public IP. On a shared network, ask an administrator to create accounts. Existing users can still sign in.'
  )
  expect(screen.getAllByRole('switch').slice(1, 4)).toEqual([
    screen.getByRole('switch', { name: 'Registration Enabled' }),
    limit,
    screen.getByRole('switch', { name: 'Password Registration' }),
  ])
  await user.click(screen.getByRole('switch', { name: 'Email Verification' }))
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  expect(get.mock.calls.map(([url]) => url)).toEqual([endpoint, endpoint])
  expect(put).toHaveBeenCalledExactlyOnceWith(endpoint, {
    key: 'EmailVerificationEnabled',
    value: true,
  })
  expect(limit).toBeChecked()
})

it('saves an explicit keyboard disable and preserves it on a fresh settings load and an unrelated save', async () => {
  const { put } = mockOptionAPI('true')
  const user = userEvent.setup()
  await openBasicAuthentication()

  const limit = screen.getByRole('switch', { name: label })
  limit.focus()
  await user.keyboard(' ')
  expect(limit).not.toBeChecked()
  expect(put).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(endpoint, {
      key: optionKey,
      value: false,
    })
  )

  cleanup()
  await openBasicAuthentication()
  expect(screen.getByRole('switch', { name: label })).not.toBeChecked()
  await user.click(screen.getByRole('switch', { name: 'Email Verification' }))
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() =>
    expect(put).toHaveBeenLastCalledWith(endpoint, {
      key: 'EmailVerificationEnabled',
      value: true,
    })
  )
  expect(put).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('switch', { name: label })).not.toBeChecked()
})

it('sends a boolean true only when the supported, disabled switch is explicitly enabled and saved', async () => {
  const { put } = mockOptionAPI('false')
  const user = userEvent.setup()
  await openBasicAuthentication()

  const limit = screen.getByRole('switch', { name: label })
  expect(limit).not.toBeChecked()
  await user.click(limit)
  expect(limit).toBeChecked()
  expect(put).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(endpoint, {
      key: optionKey,
      value: true,
    })
  )
})

it.each([
  { scenario: 'the old server omits the option', value: undefined },
  { scenario: 'the server sends a non-boolean value', value: 'unknown' },
])('hides and never posts the option when $scenario', async ({ value }) => {
  const { put } = mockOptionAPI(value)
  const user = userEvent.setup()
  await openBasicAuthentication()

  expect(screen.queryByRole('switch', { name: label })).not.toBeInTheDocument()
  await user.click(screen.getByRole('switch', { name: 'Email Verification' }))
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(endpoint, {
      key: 'EmailVerificationEnabled',
      value: true,
    })
  )
})

it('reports a rejected write and does not show a successful update', async () => {
  const { put } = mockOptionAPI('true')
  put.mockResolvedValueOnce({
    data: { success: false, message: 'Setting unavailable' },
  })
  const user = userEvent.setup()
  await openBasicAuthentication()

  await user.click(screen.getByRole('switch', { name: label }))
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  expect(await screen.findByText('Setting unavailable')).toBeVisible()
  expect(
    screen.queryByText('Setting updated successfully')
  ).not.toBeInTheDocument()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled()
  )
})
