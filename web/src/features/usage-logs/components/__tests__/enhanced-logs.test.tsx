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
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'
import { useUsageLogPreferencesStore } from '@/stores/usage-log-preferences-store'

import { usageLogSchema } from '../../data/schema'
import { UsageLogs } from '../../index'

async function renderLogs(role: number, record: Record<string, unknown> = {}) {
  useAuthStore.getState().auth.setUser({ id: 7, username: 'tester', role })
  const calls: URL[] = []
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    let data: unknown = { quota: 0, rpm: 0, tpm: 0 }
    if (url.startsWith('/api/log?') || url.startsWith('/api/log/self?')) {
      calls.push(new URL(url, 'http://localhost'))
      const self = url.startsWith('/api/log/self?')
      const log = usageLogSchema.parse({
        id: 1,
        user_id: 7,
        username: 'sample-user',
        user_email: 'sample@example.com',
        created_at: 1788840000,
        type: 2,
        content: '',
        token_name: 'local-editor',
        token_id: 2,
        model_name: 'demo-model',
        group: 'standard',
        ip: '192.0.2.3',
        channel: 8,
        channel_name: 'demo-channel',
        request_id: self ? 'self-req' : 'admin-req',
        upstream_request_id: 'provider-req',
        other: JSON.stringify({
          reasoning_effort: 'xhigh',
          request_path: '/v1/responses?key=hidden',
          billing_mode: 'tiered_expr',
          billing_unit: 'token',
          group_ratio: 0.3,
          user_agent: 'local-client',
        }),
        ...record,
      })
      data = { items: [log], total: 1 }
    } else if (
      url === '/api/group/' ||
      url === '/api/subscription/admin/plans'
    ) {
      data = []
    } else if (url === '/api/user/self/groups') data = {}
    else if (url === '/api/subscription/self') data = { subscriptions: [] }
    return { data: { success: true, data } }
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const logs = createRoute({
    getParentRoute: () => auth,
    path: '/usage-logs/$section',
    component: UsageLogs,
    validateSearch: (search: Record<string, unknown>) => search,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([logs])]),
    history: createMemoryHistory({
      initialEntries: ['/usage-logs/common?upstreamRequestId=provider-req'],
    }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await screen.findByText('local-editor')
  return calls
}

afterEach(() => {
  cleanup()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  useUsageLogPreferencesStore.getState().setEnhanced(true)
  localStorage.clear()
})

test('admin can identify a user, key and effort, and masking hides their values', async () => {
  const user = userEvent.setup()
  const calls = await renderLogs(ROLE.ADMIN)
  expect(calls[0].searchParams.get('include_user_info')).toBe('true')
  expect(calls[0].searchParams.get('upstream_request_id')).toBe('provider-req')
  const headers = screen
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent)
  expect(
    headers.slice(headers.indexOf('Model'), headers.indexOf('Model') + 3)
  ).toEqual(['Model', 'Reasoning Effort', 'Endpoint'])
  expect(headers).toEqual(
    expect.arrayContaining([
      'User',
      'Username',
      'API Key',
      'Group',
      'Billing Mode',
      'Details',
    ])
  )
  expect(screen.getByText('sample@example.com')).toBeVisible()
  expect(screen.getByText('#7')).toBeVisible()
  expect(screen.getByText('sample-user')).toBeVisible()
  expect(screen.getByText('xhigh')).toBeVisible()
  expect(screen.getByText('/v1/responses')).toBeVisible()
  expect(screen.getByText('Token-based')).toBeVisible()
  expect(screen.queryByText('provider-req')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  const table = within(screen.getByRole('table'))
  for (const value of [
    'sample-user',
    'sample@example.com',
    '#7',
    'local-editor',
    'standard',
  ]) {
    expect(table.queryByText(value)).not.toBeInTheDocument()
    expect(table.queryByTitle(value)).not.toBeInTheDocument()
  }
})

test('admin switching to only mine cannot see or filter on privileged data even when a stale payload includes it', async () => {
  const user = userEvent.setup()
  const calls = await renderLogs(ROLE.ADMIN, {
    other: JSON.stringify({
      queue_wait_ms: 18,
      admin_info: {
        request_queue: {
          mode: 'enforce',
          class: 'large',
          body_bytes: 512,
          declared_bytes: 260,
          wait_ms: 701,
        },
      },
    }),
  })
  await user.click(screen.getByRole('tab', { name: 'Only Mine' }))
  expect(await screen.findByText('self-req')).toBeVisible()
  expect(calls.at(-1)?.pathname).toBe('/api/log/self')
  expect(calls.at(-1)?.searchParams.has('include_user_info')).toBe(false)
  expect(calls.at(-1)?.searchParams.has('upstream_request_id')).toBe(false)
  expect(screen.queryByText('sample@example.com')).not.toBeInTheDocument()
  expect(screen.queryByText('sample-user')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'View' }))
  const menu = await screen.findByRole('menu')
  expect(
    within(menu).queryByText('Upstream Request ID')
  ).not.toBeInTheDocument()
  expect(within(menu).queryByText('Channel')).not.toBeInTheDocument()
  expect(within(menu).queryByText('Username')).not.toBeInTheDocument()
  expect(within(menu).queryByText('Request size')).not.toBeInTheDocument()
  expect(within(menu).queryByText('Request class')).not.toBeInTheDocument()
  const wait = within(menu).getByRole('menuitemcheckbox', {
    name: 'Queue wait',
  })
  expect(wait).not.toBeChecked()
  await user.click(wait)
  await user.keyboard('{Escape}')
  expect(screen.getByText('18 ms')).toBeVisible()
  expect(screen.queryByText('701 ms')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /^Expand/ }))
  expect(
    screen.queryByPlaceholderText('Upstream Request ID')
  ).not.toBeInTheDocument()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).queryByText('provider-req')).not.toBeInTheDocument()
  expect(within(dialog).getByText('18 ms')).toBeVisible()
  expect(dialog).not.toHaveTextContent(/Queue mode|Large|512 B|260 B|701 ms/)
})

test('admin queue columns are opt-in and show observed admission data without inventing a wait', async () => {
  const user = userEvent.setup()
  await renderLogs(ROLE.ADMIN, {
    use_time: 2.5,
    other: JSON.stringify({
      queue_wait_ms: 870,
      admin_info: {
        request_queue: {
          mode: 'observe',
          class: 'unknown',
          body_bytes: 1_200_023,
          declared_bytes: 417,
          wait_ms: 438,
        },
      },
    }),
  })
  const table = within(screen.getByRole('table'))
  await user.click(screen.getByRole('button', { name: 'View' }))
  const menu = within(await screen.findByRole('menu'))
  for (const name of ['Request size', 'Request class', 'Queue wait']) {
    const toggle = menu.getByRole('menuitemcheckbox', { name })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    expect(toggle).toBeChecked()
  }
  await user.keyboard('{Escape}')
  expect(table.getByText('1.2 MB')).toBeVisible()
  expect(table.getByText('Unknown')).toBeVisible()
  expect(table.getByText('Observe only')).toBeVisible()
  expect(table.getByText('2.5s')).toBeVisible()
  expect(table.queryByText(/(870|438) ms/)).not.toBeInTheDocument()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Observe only')).toBeVisible()
  expect(within(dialog).getByText('Size after decompression')).toBeVisible()
  expect(within(dialog).getByText('1,200,023 B')).toBeVisible()
  expect(within(dialog).getByText('Declared size')).toBeVisible()
  expect(within(dialog).getByText('417 B')).toBeVisible()
  expect(within(dialog).getByText('Admission class')).toBeVisible()
  expect(within(dialog).getByText(/Compressed requests/)).toBeVisible()
  expect(dialog).not.toHaveTextContent(/Queue wait|870 ms|438 ms/)
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  expect(
    table.queryByText(/1\.2 MB|Unknown|Observe only/)
  ).not.toBeInTheDocument()
  expect(table.getByText('2.5s')).toBeVisible()
})

test('a personal zero wait is visible in details before opting in and stays separate from forwarding time', async () => {
  const user = userEvent.setup()
  await renderLogs(ROLE.USER, {
    use_time: 1.5,
    is_stream: true,
    other: JSON.stringify({ queue_wait_ms: 0, frt: 200 }),
  })
  expect(screen.queryByText('Queue wait')).not.toBeInTheDocument()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText('No wait (0 ms)')).toBeVisible()
  expect(dialog.getByText('1.5s')).toBeVisible()
  expect(dialog.getByText(/FRT: 0.2s/)).toBeVisible()
  expect(dialog.queryByText('Queue mode')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'View' }))
  const menu = within(await screen.findByRole('menu'))
  expect(menu.queryByText('Request size')).not.toBeInTheDocument()
  expect(menu.queryByText('Request class')).not.toBeInTheDocument()
  await user.click(menu.getByRole('menuitemcheckbox', { name: 'Queue wait' }))
  await user.keyboard('{Escape}')
  expect(screen.getByText('No wait (0 ms)')).toBeVisible()
  expect(screen.getByText('1.5s')).toBeVisible()
  expect(screen.getByText('0.2s')).toBeVisible()
})

test('an old log has no queue details and shows a dash when the wait column is enabled', async () => {
  const user = userEvent.setup()
  await renderLogs(ROLE.USER, { other: '{}' })
  await user.click(screen.getByRole('button', { name: 'View' }))
  await user.click(
    await screen.findByRole('menuitemcheckbox', { name: 'Queue wait' })
  )
  await user.keyboard('{Escape}')
  const header = screen.getByRole('columnheader', {
    name: 'Queue wait',
  }) as HTMLTableCellElement
  const row = screen.getByText('local-editor').closest('tr')
  expect(row?.cells[header.cellIndex]).toHaveTextContent('—')
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).not.toHaveTextContent(/Queue wait|Queue mode|No wait/)
})

test('a mismatched owner in a personal response cannot reveal a wait in the table or details', async () => {
  const user = userEvent.setup()
  await renderLogs(ROLE.USER, {
    user_id: 18,
    other: JSON.stringify({ queue_wait_ms: 327 }),
  })
  await user.click(screen.getByRole('button', { name: 'View' }))
  await user.click(
    await screen.findByRole('menuitemcheckbox', { name: 'Queue wait' })
  )
  await user.keyboard('{Escape}')
  expect(screen.queryByText('327 ms')).not.toBeInTheDocument()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).not.toHaveTextContent(/Queue wait|327 ms/)
})

test('invalid queue measurements do not become a direct admission, a byte count or a class', async () => {
  const user = userEvent.setup()
  await renderLogs(ROLE.ADMIN, {
    other: JSON.stringify({
      queue_wait_ms: '0',
      admin_info: {
        request_queue: {
          mode: 'enforce',
          class: 'unexpected-class',
          body_bytes: -1,
          declared_bytes: null,
          wait_ms: 0.1,
        },
      },
    }),
  })
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Enforced')).toBeVisible()
  expect(dialog).not.toHaveTextContent(
    /Queue wait|No wait|unexpected-class|Admission class|Declared size|Size after decompression/
  )
})

test('personal view can enable IP and copy a request ID, but cannot reveal these via the table when masked', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await renderLogs(ROLE.USER)
  expect(screen.queryByText('192.0.2.3')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'View' }))
  await user.click(await screen.findByRole('menuitemcheckbox', { name: 'IP' }))
  await user.keyboard('{Escape}')
  expect(await screen.findByText('192.0.2.3')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Request ID: self-req' }))
  expect(copy).toHaveBeenCalledWith('self-req')
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  await waitFor(() =>
    expect(screen.queryByText('192.0.2.3')).not.toBeInTheDocument()
  )
  expect(screen.queryByText('self-req')).not.toBeInTheDocument()
})

test('the keyboard switch restores the original columns without requesting user details and remembers the enhanced column choices', async () => {
  const user = userEvent.setup()
  const calls = await renderLogs(ROLE.ADMIN)
  const toggle = screen.getByRole('switch', { name: 'Enhanced view' })
  expect(toggle).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'View' }))
  await user.click(
    await screen.findByRole('menuitemcheckbox', { name: 'Upstream Request ID' })
  )
  await user.keyboard('{Escape}')
  expect(await screen.findByText('provider-req')).toBeVisible()
  toggle.focus()
  await user.keyboard(' ')
  expect(toggle).not.toBeChecked()
  await screen.findByText('local-editor')
  expect(calls.at(-1)?.searchParams.has('include_user_info')).toBe(false)
  expect(screen.getByRole('columnheader', { name: 'Token' })).toBeVisible()
  expect(screen.queryByText('sample@example.com')).not.toBeInTheDocument()
  expect(screen.queryByText('xhigh')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'View' }))
  expect(
    await screen.findByRole('menuitemcheckbox', { name: 'Token' })
  ).toBeChecked()
  expect(
    screen.queryByRole('menuitemcheckbox', { name: 'Upstream Request ID' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('menuitemcheckbox', {
      name: /^(Request size|Request class|Queue wait)$/,
    })
  ).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.click(toggle)
  expect(await screen.findByText('provider-req')).toBeVisible()
})

test('missing profile data falls back to the ID and absent request metadata never implies token billing', async () => {
  await renderLogs(ROLE.ADMIN, { user_email: undefined, other: '{}' })
  expect(screen.getByText('#7')).toBeVisible()
  expect(screen.getByText('sample-user')).toBeVisible()
  expect(screen.queryByText('Deleted')).not.toBeInTheDocument()
  expect(screen.queryByText('Token-based')).not.toBeInTheDocument()
})

test('a deleted user has a non-interactive label rather than stale email or a profile action', async () => {
  await renderLogs(ROLE.ADMIN, { user_deleted: true })
  expect(screen.getByText('Deleted #7')).toBeVisible()
  expect(screen.queryByText('sample@example.com')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /#7/ })).not.toBeInTheDocument()
})

test.each([
  [{ model_price: 0.01, model_ratio: 1 }, 'Per Request'],
  [{ billing_mode: 'tiered_expr', model_price: 0.01 }, 'Dynamic Pricing'],
  [{ billing_unit: 'token', violation_fee: true }, 'Violation Fee'],
] as const)(
  'billing display uses recorded metadata %j without re-pricing',
  async (other, label) => {
    await renderLogs(ROLE.USER, { other: JSON.stringify(other) })
    const header = screen.getByRole('columnheader', {
      name: 'Billing Mode',
    }) as HTMLTableCellElement
    const row = screen.getByText('local-editor').closest('tr')
    expect(row?.cells[header.cellIndex]).toHaveTextContent(label)
  }
)
