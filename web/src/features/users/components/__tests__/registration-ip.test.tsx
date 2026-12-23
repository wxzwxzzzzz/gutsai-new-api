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
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { Route as UsersRoute } from '@/routes/_authenticated/users/index'
import { useAuthStore } from '@/stores/auth-store'

import { UsersProvider } from '../users-provider'
import { UsersTable } from '../users-table'

const ipv4 = '192.0.2.250'
const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334'
const otherIP = '198.51.100.12'
const usersKey = { queryKey: ['users'] }

function login(role: number, sid = 'session-a') {
  useAuthStore.getState().auth.setBundle({
    access_token: 'synthetic-console-token',
    access_expires_at: 2_000_000_000,
    token_type: 'Bearer',
    session: {
      sid,
      current: true,
      login_method: 'password',
      ip: otherIP,
      user_agent: '',
      created_at: 1_800_000_000,
      last_active_at: 1_800_000_000,
      expires_at: 2_000_000_000,
    },
    user: { id: 100, username: 'viewer', role },
  })
}

function person(id: number, username: string, registrationIP?: string) {
  return {
    id,
    username,
    display_name: '',
    role: ROLE.USER,
    status: 1,
    quota: 0,
    used_quota: 0,
    request_count: 0,
    group: 'default',
    email: `${username}@example.invalid`,
    registration_ip: registrationIP,
    last_login_ip: otherIP,
  }
}

function response(...items: ReturnType<typeof person>[]) {
  return { data: { success: true, data: { items, total: items.length } } }
}

function pendingList() {
  let resolve: (value: ReturnType<typeof response>) => void = () => {
    throw new Error('Expected the promise executor to have run')
  }
  const promise = new Promise<ReturnType<typeof response>>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const clients: QueryClient[] = []
beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  useAuthStore.getState().auth.reset()
  localStorage.clear()
  sessionStorage.clear()
})

async function showUsers(path = '/users/') {
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const users = createRoute({
    getParentRoute: () => auth,
    path: 'users/',
    validateSearch: UsersRoute.options.validateSearch,
    component: () => (
      <TooltipProvider>
        <UsersProvider>
          <UsersTable />
        </UsersProvider>
      </TooltipProvider>
    ),
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([users])]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  clients.push(client)
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return client
}

it('shows registration IP immediately after email only using the server field, including historical blanks', async () => {
  login(ROLE.SUPER_ADMIN)
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/group/') return { data: { success: true, data: [] } }
    return response(
      person(1, 'ipv4-user', ipv4),
      person(2, 'ipv6-user', ipv6),
      person(3, 'historical-user', ' '),
      person(4, 'missing-user')
    )
  })

  await showUsers()
  expect(await screen.findByText(ipv6)).toBeVisible()
  expect(screen.getByText(ipv4)).toBeVisible()
  const headers = screen.getAllByRole('columnheader')
  const emailColumn = screen.getByRole('columnheader', {
    name: 'User email address',
  })
  const ipColumn = screen.getByRole('columnheader', { name: 'Registration IP' })
  const ipIndex = headers.indexOf(ipColumn)
  expect(ipIndex).toBe(headers.indexOf(emailColumn) + 1)
  for (const username of ['historical-user', 'missing-user']) {
    const row = screen.getByRole('row', { name: new RegExp(username) })
    expect(within(row).getAllByRole('cell')[ipIndex]).toHaveTextContent(/^—$/)
  }
  expect(screen.queryByText(otherIP)).not.toBeInTheDocument()
  expect(get.mock.calls.map(([url]) => url).sort()).toEqual([
    '/api/group/',
    '/api/user/',
  ])
  for (const storage of [localStorage, sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i) ?? ''
      expect(storage.getItem(key)).not.toContain(ipv4)
      expect(storage.getItem(key)).not.toContain(ipv6)
    }
  }
})

it('shows the complete IPv6 from search on the wrapping mobile card, with no IP in print', async () => {
  login(ROLE.SUPER_ADMIN)
  const matchMedia = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const result = matchMedia(query)
    return {
      ...result,
      matches: result.matches || query === '(max-width: 640px)',
    }
  })
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/group/') return { data: { success: true, data: [] } }
    return response(person(2, 'search-user', ipv6))
  })

  await showUsers('/users/?filter=search-user')
  const label = await screen.findByText('Registration IP')
  const address = screen.getByText(ipv6)
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(label).toBeVisible()
  expect(screen.getByText('search-user@example.invalid')).toBeVisible()
  expect(address).toBeVisible()
  expect(address).toHaveClass('whitespace-normal', 'wrap-anywhere')
  expect(address).not.toHaveClass('truncate')
  expect(address).toHaveClass('print:hidden')
  expect(get.mock.calls.map(([url]) => url).sort()).toEqual([
    '/api/group/',
    '/api/user/search?keyword=search-user&group=&p=1&page_size=10',
  ])
})

it('does not show the column for a root role without an active console session', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 100, username: 'viewer', role: ROLE.SUPER_ADMIN })
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/group/') return { data: { success: true, data: [] } }
    return response(person(1, 'no-session-user', ipv4))
  })

  await showUsers()
  expect(
    await screen.findByText('no-session-user@example.invalid')
  ).toBeVisible()
  expect(screen.queryByText('Registration IP')).not.toBeInTheDocument()
  expect(screen.queryByText(ipv4)).not.toBeInTheDocument()
})

it.each([
  {
    transition: 'a downgrade without changing SID',
    role: ROLE.ADMIN,
    sid: 'session-a',
  },
  {
    transition: 'a different root session',
    role: ROLE.SUPER_ADMIN,
    sid: 'session-b',
  },
])(
  'isolates completed and pending IP results across $transition',
  async ({ role, sid }) => {
    login(ROLE.SUPER_ADMIN)
    const previous = pendingList()
    const current = pendingList()
    let oldSignal: AbortSignal | undefined
    let previousRequests = 0
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === '/api/group/') return { data: { success: true, data: [] } }
      const auth = useAuthStore.getState().auth
      if (
        auth.user?.role === ROLE.SUPER_ADMIN &&
        auth.session?.sid === 'session-a'
      ) {
        previousRequests++
        if (previousRequests === 1) {
          return response(person(1, 'previous-user', ipv4))
        }
        oldSignal = config?.signal as AbortSignal | undefined
        return previous.promise
      }
      return current.promise
    })

    const client = await showUsers()
    expect(await screen.findByText(ipv4)).toBeVisible()
    const oldCacheEntries = client.getQueryCache().findAll(usersKey)
    act(() => {
      void client.refetchQueries(usersKey)
    })
    await waitFor(() => expect(oldSignal).toBeDefined())

    act(() => login(role, sid))
    expect(screen.queryByText(ipv4)).not.toBeInTheDocument()
    expect(
      screen.queryByText('previous-user@example.invalid')
    ).not.toBeInTheDocument()
    expect(oldSignal?.aborted).toBe(true)
    for (const query of oldCacheEntries) {
      expect(client.getQueryCache().findAll(usersKey)).not.toContain(query)
    }

    await act(async () => {
      previous.resolve(response(person(1, 'late-user', ipv4)))
      current.resolve(response(person(1, 'current-user', ipv6)))
    })
    expect(
      await screen.findByText('current-user@example.invalid')
    ).toBeVisible()
    expect(
      screen.queryByText('late-user@example.invalid')
    ).not.toBeInTheDocument()
    expect(screen.queryByText(ipv4)).not.toBeInTheDocument()
    if (role === ROLE.ADMIN) {
      expect(screen.queryByText('Registration IP')).not.toBeInTheDocument()
      expect(screen.queryByText(ipv6)).not.toBeInTheDocument()
      const results = client.getQueriesData(usersKey)
      expect(results).toHaveLength(1)
      expect(results[0][1]).toMatchObject({
        items: [
          expect.not.objectContaining({ registration_ip: expect.anything() }),
        ],
        registrationIPs: undefined,
      })
    } else {
      expect(screen.getByText(ipv6)).toBeVisible()
    }
  }
)

it('removes the IP and the list on logout without waiting for navigation or issuing another user-list request', async () => {
  login(ROLE.SUPER_ADMIN)
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/group/') return { data: { success: true, data: [] } }
    return response(person(1, 'logout-user', ipv4))
  })

  const client = await showUsers()
  expect(await screen.findByText(ipv4)).toBeVisible()

  act(() => useAuthStore.getState().auth.reset())

  expect(screen.queryByText('Registration IP')).not.toBeInTheDocument()
  expect(screen.queryByText(ipv4)).not.toBeInTheDocument()
  expect(
    screen.queryByText('logout-user@example.invalid')
  ).not.toBeInTheDocument()
  expect(client.getQueryCache().findAll(usersKey)).toHaveLength(0)
  expect(get.mock.calls.map(([url]) => url).sort()).toEqual([
    '/api/group/',
    '/api/user/',
  ])
})
