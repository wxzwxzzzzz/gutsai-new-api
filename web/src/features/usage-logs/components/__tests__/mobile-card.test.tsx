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
  createTable,
  getCoreRowModel,
  type VisibilityState,
} from '@tanstack/react-table'
import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { expect, it, vi } from 'vitest'

import { usageLogSchema, type UsageLog } from '../../data/schema'
import type { RequestQueueInfo } from '../../types'
import { useCommonLogsColumns } from '../columns/common-logs-columns'
import { UsageLogsMobileList } from '../usage-logs-mobile-card'
import { UsageLogsProvider, useUsageLogsContext } from '../usage-logs-provider'

const longName = 'enterprise-production-failover-2026-without-any-short-alias'
const log = usageLogSchema.parse({
  id: 1,
  user_id: 2,
  created_at: 1788840000,
  type: 2,
  content: '',
  model_name: longName,
  username: 'production-admin',
  channel: 372,
  channel_name: longName,
  token_name: 'backend-production-token',
  group: 'enterprise-production',
  quota: 123456789,
  use_time: 1.5,
  prompt_tokens: 1200,
  completion_tokens: 800,
  other: JSON.stringify({
    cache_tokens: 300,
    cache_creation_tokens_5m: 200,
    model_ratio: 1,
  }),
})

function Fixture(props: {
  enhanced?: boolean
  admin?: boolean
  visibility?: VisibilityState
  logs?: UsageLog[]
  loading?: boolean
}) {
  const columns = useCommonLogsColumns(
    props.admin ?? true,
    false,
    false,
    props.enhanced
  )
  const context = useUsageLogsContext()
  const table = createTable({
    data: props.logs ?? [log],
    columns,
    getCoreRowModel: getCoreRowModel(),
    state: {},
    onStateChange: () => {},
    renderFallbackValue: null,
  })
  table.setOptions((options) => ({
    ...options,
    state: { ...table.initialState, columnVisibility: props.visibility ?? {} },
  }))
  return (
    <>
      <button type='button' onClick={() => context.setSensitiveVisible(false)}>
        Hide sensitive data
      </button>
      <UsageLogsMobileList
        enhanced={props.enhanced}
        table={table}
        logCategory='common'
        isLoading={props.loading}
      />
    </>
  )
}

function renderLogs(props: Parameters<typeof Fixture>[0] = {}) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <UsageLogsProvider>
        <Fixture {...props} />
      </UsageLogsProvider>
    </QueryClientProvider>
  )
}

it('shows model mismatch evidence when tapping the mobile model badge', async () => {
  const user = userEvent.setup()
  renderLogs({
    logs: [
      {
        ...log,
        other: JSON.stringify({
          response_model: {
            requested_model: longName,
            upstream_model: 'mapped-model',
            returned_model: 'unexpected-model',
          },
        }),
      },
    ],
  })
  await user.click(
    screen.getByRole('button', {
      name: `Model: ${longName}, Response model: unexpected-model`,
    })
  )
  const dialog = await screen.findByRole('dialog', { name: 'Model' })
  expect(
    within(dialog).getByText('Response model: unexpected-model')
  ).toBeVisible()
  expect(within(dialog).getByText('mapped-model')).toBeVisible()
  expect(within(dialog).getByText('unexpected-model')).toBeVisible()
})

it('opens long channel text on tap and copies the complete value', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  renderLogs()
  await user.click(
    screen.getByRole('button', { name: `Channel: ${longName} #372` })
  )
  const dialog = await screen.findByRole('dialog', { name: 'Channel' })
  expect(within(dialog).getByText(`${longName} #372`)).toHaveClass(
    '[overflow-wrap:anywhere]'
  )
  await user.click(
    within(dialog).getByRole('button', { name: 'Copy to clipboard' })
  )
  expect(copy).toHaveBeenCalledWith(`${longName} #372`)
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(
    screen.getByRole('button', { name: `Channel: ${longName} #372` })
  ).toHaveFocus()
})

it.each([false, true])(
  'copies the full mobile model name with the keyboard without opening details when there is no mapping or difference (response observed: %s)',
  async (observed) => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    renderLogs({
      logs: [
        {
          ...log,
          other: observed
            ? JSON.stringify({
                response_model: {
                  requested_model: longName,
                  upstream_model: longName,
                  returned_model: longName,
                },
              })
            : log.other,
        },
      ],
    })
    const button = screen.getByRole('button', { name: `Model: ${longName}` })
    const modelText = within(button).getByText(longName)
    expect(modelText).toHaveClass(
      'line-clamp-2',
      'leading-5',
      '[overflow-wrap:anywhere]'
    )
    expect(modelText.closest('[data-slot="status-badge"]')).toHaveClass(
      'max-w-full',
      'min-h-6',
      'py-px'
    )
    button.focus()
    await user.keyboard('{Enter}')
    expect(copy).toHaveBeenCalledWith(longName)
    expect(
      screen.queryByRole('dialog', { name: 'Model' })
    ).not.toBeInTheDocument()
  }
)

it('hides sensitive names and disables full-text inspection when privacy is enabled', async () => {
  const user = userEvent.setup()
  renderLogs()
  await user.click(screen.getByRole('button', { name: 'Hide sensitive data' }))
  expect(screen.queryByText('production-admin')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Channel:/ })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Token:/ })
  ).not.toBeInTheDocument()
})

it('respects hidden columns and omits admin fields in the self view', () => {
  renderLogs({
    admin: false,
    visibility: { token_name: false, model_name: false },
  })
  expect(
    screen.queryByRole('button', {
      name: /Channel:|User:|Token:|Group:|Model:/,
    })
  ).not.toBeInTheDocument()
  expect(screen.queryByText('enterprise-production')).not.toBeInTheDocument()
})

it('keeps input, output and cache quantities readable without empty metric cells', () => {
  renderLogs()
  expect(screen.getByText('Input')).toBeVisible()
  expect(screen.getByText('Output')).toBeVisible()
  expect(screen.getByText(/300/)).toBeVisible()
  expect(screen.getByText('Cache ↑ 200')).toBeVisible()
})

it('shows the established empty state when no logs exist', () => {
  renderLogs({ logs: [] })
  expect(screen.getByText('No Logs Found')).toBeVisible()
})

it.each([false, true])(
  'keeps timing in the right column for streaming=%s',
  (streaming) => {
    renderLogs({
      logs: [
        {
          ...log,
          is_stream: streaming,
          use_time: 58,
          other: JSON.stringify({ frt: 58000 }),
        },
      ],
    })
    const row = screen
      .getByRole('button', { name: /^Time:/ })
      .closest('[data-slot="log-time-and-timing"]')
    expect(row).toHaveClass('grid', 'grid-cols-2')
    expect(
      screen.getByRole('button', { name: /^Time:/ }).parentElement
    ).toHaveClass('flex-col', 'justify-between')
    expect(
      within(row as HTMLElement)
        .getByText('Duration')
        .closest('.col-start-2')
    ).not.toBeNull()
    if (streaming) {
      expect(within(row as HTMLElement).getByText('First token')).toBeVisible()
    }
  }
)

it('retains the user avatar and model badge in the mobile summary', () => {
  renderLogs()
  expect(screen.getByText('P')).toBeVisible()
  const modelButton = screen.getByRole('button', { name: `Model: ${longName}` })
  expect(modelButton.querySelector('[data-slot="status-badge"]')).not.toBeNull()
})

it('omits unused token and throughput placeholders for async jobs', () => {
  renderLogs({
    logs: [
      {
        ...log,
        prompt_tokens: 0,
        completion_tokens: 0,
        other: JSON.stringify({ is_task: true }),
      },
    ],
  })
  expect(screen.getByText('Async')).toBeVisible()
  expect(screen.queryByText('Input')).not.toBeInTheDocument()
  const timing = screen
    .getByRole('button', { name: /^Time:/ })
    .closest('[data-slot="log-time-and-timing"]')
  expect(within(timing as HTMLElement).queryByText('—')).not.toBeInTheDocument()
})

it('labels a task whose result was returned in the response as synchronous', () => {
  renderLogs({
    logs: [
      {
        ...log,
        prompt_tokens: 0,
        completion_tokens: 0,
        other: JSON.stringify({ is_task: true, task_sync: true }),
      },
    ],
  })
  expect(screen.getByText('Sync')).toBeVisible()
  expect(screen.queryByText('Async')).not.toBeInTheDocument()
})

it('shows mapped model names in full when inspecting a mobile model badge', async () => {
  const user = userEvent.setup()
  renderLogs({
    logs: [
      {
        ...log,
        other: JSON.stringify({
          is_model_mapped: true,
          upstream_model_name:
            'provider-production-mapped-model-with-a-long-name',
        }),
      },
    ],
  })
  await user.click(screen.getByRole('button', { name: `Model: ${longName}` }))
  const dialog = await screen.findByRole('dialog', { name: 'Model' })
  expect(within(dialog).getByText('Actual Model')).toBeVisible()
  expect(
    within(dialog).getByText(
      'provider-production-mapped-model-with-a-long-name'
    )
  ).toBeVisible()
})

it('shows loading placeholders without displaying stale log fields', () => {
  renderLogs({ loading: true })
  expect(screen.getByRole('status', { name: 'Loading' })).toHaveAttribute(
    'aria-busy',
    'true'
  )
  expect(
    screen.queryByRole('button', { name: /^Model:/ })
  ).not.toBeInTheDocument()
})

it('enhanced mobile keeps the group independent of the key, and opens the full request ID without exposing admin metadata', async () => {
  const user = userEvent.setup()
  renderLogs({
    enhanced: true,
    admin: false,
    visibility: { token_name: false },
    logs: [
      {
        ...log,
        user_email: 'sample@example.com',
        upstream_request_id: 'provider-request',
        request_id: longName,
        other: JSON.stringify({
          request_path: '/v1/responses?key=hidden',
          reasoning_effort: 'medium',
          model_ratio: 1,
          user_group_ratio: 0.5,
          group_ratio: 2,
        }),
      },
    ],
  })
  expect(screen.getByText('enterprise-production')).toBeVisible()
  expect(screen.getByText('Group Ratio: 0.5×')).toBeVisible()
  expect(screen.getByText('medium')).toBeVisible()
  expect(screen.getByText('/v1/responses')).toBeVisible()
  expect(screen.getByText('Token-based')).toBeVisible()
  for (const text of [
    log.token_name,
    log.username,
    'provider-request',
    'sample@example.com',
  ]) {
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  }
  const button = screen.getByRole('button', { name: `Request ID: ${longName}` })
  await user.click(button)
  const dialog = await screen.findByRole('dialog', { name: 'Request ID' })
  expect(within(dialog).getByText(longName)).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(button).toHaveFocus())
})

it('offers user information and copy when an administrator taps the enhanced username', async () => {
  const user = userEvent.setup()
  renderLogs({ enhanced: true })
  await user.click(
    screen.getByRole('button', { name: `Username: ${log.username}` })
  )
  const details = await screen.findByRole('dialog', { name: 'Username' })
  expect(
    within(details).getByRole('button', { name: 'User Information' })
  ).toBeVisible()
  expect(
    within(details).getByRole('button', { name: 'Copy to clipboard' })
  ).toBeVisible()
})

it('does not offer user details for a deleted account in the enhanced username view', async () => {
  const user = userEvent.setup()
  renderLogs({ enhanced: true, logs: [{ ...log, user_deleted: true }] })
  await user.click(screen.getByRole('button', { name: /^Username:/ }))
  const details = await screen.findByRole('dialog', { name: 'Username' })
  expect(
    within(details).queryByRole('button', { name: 'User Information' })
  ).not.toBeInTheDocument()
})

it('enhanced mobile masks admin identities, IP and group details without masking the recorded billing unit', async () => {
  const user = userEvent.setup()
  renderLogs({
    enhanced: true,
    logs: [
      {
        ...log,
        user_email: 'sample@example.com',
        ip: '192.0.2.1',
        other: JSON.stringify({ group_ratio: 0.2, billing_unit: 'request' }),
      },
    ],
  })
  expect(
    screen.getByRole('button', { name: 'User: sample@example.com #2' })
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: `Username: ${log.username}` })
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Hide sensitive data' }))
  expect(
    screen.queryByRole('button', { name: /^(User|Username|Group|IP|API Key):/ })
  ).not.toBeInTheDocument()
  expect(screen.queryByText('Group Ratio: 0.2×')).not.toBeInTheDocument()
  expect(screen.getByText('Per Request')).toBeVisible()
})

function logWithQueue(queue: RequestQueueInfo): UsageLog {
  return {
    ...log,
    other: JSON.stringify({ admin_info: { request_queue: queue } }),
  }
}

it('shows the enforced wait independently of forwarding time and never substitutes declared size for a missing body on mobile', async () => {
  const user = userEvent.setup()
  const error = logWithQueue({
    mode: 'enforce',
    class: 'medium',
    declared_bytes: 951,
    wait_ms: 1234,
  })
  renderLogs({
    enhanced: true,
    logs: [{ ...error, type: 5 }],
  })
  expect(screen.queryByText('Request size')).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Request class: Medium' })
  ).toBeVisible()
  expect(screen.getByText('1.5s')).toBeVisible()
  const wait = screen.getByRole('button', { name: 'Queue wait: 1,234 ms' })
  expect(wait.closest('.col-span-2')).not.toBeNull()
  wait.focus()
  await user.keyboard('{Enter}')
  const field = await screen.findByRole('dialog', { name: 'Queue wait' })
  expect(within(field).getByText('1,234 ms')).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(wait).toHaveFocus())
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Enforced')).toBeVisible()
  expect(within(dialog).getByText('1,234 ms')).toBeVisible()
  expect(within(dialog).getByText('951 B')).toBeVisible()
  expect(within(dialog).queryByText('Size after decompression')).toBeNull()
})

it('hides mobile queue values and their inspection actions in privacy mode, including in log details', async () => {
  const user = userEvent.setup()
  renderLogs({
    enhanced: true,
    logs: [
      logWithQueue({
        mode: 'observe',
        class: 'normal',
        body_bytes: 0,
        declared_bytes: 91,
        wait_ms: 0,
      }),
    ],
  })
  for (const name of [
    'Request size: 0 B',
    'Request class: Normal',
    'Queue wait: Observe only',
  ]) {
    expect(screen.getByRole('button', { name })).toBeVisible()
  }
  await user.click(screen.getByRole('button', { name: 'Hide sensitive data' }))
  expect(
    screen.queryByRole('button', {
      name: /^(Request size|Request class|Queue wait):/,
    })
  ).toBeNull()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).not.toHaveTextContent(
    /Observe only|Normal|0 B|91 B|Queue wait/
  )
  expect(within(dialog).getByText('1.5s')).toBeVisible()
})

it('only displays the top-level enforced wait in personal mobile logs, even with stale admin measurements', () => {
  const request_queue = {
    mode: 'enforce',
    class: 'large',
    body_bytes: 12,
    wait_ms: 58,
  }
  const admin_info = { request_queue }
  renderLogs({
    admin: false,
    enhanced: true,
    logs: [
      { ...log, other: JSON.stringify({ queue_wait_ms: 7, admin_info }) },
      { ...log, id: 2, other: JSON.stringify({ admin_info }) },
      {
        ...log,
        id: 3,
        other: JSON.stringify({
          queue_wait_ms: 0,
          admin_info: { request_queue: { ...request_queue, mode: 'observe' } },
        }),
      },
    ],
  })
  const wait = screen.getByRole('button', { name: /^Queue wait:/ })
  expect(wait).toHaveAccessibleName('Queue wait: 7 ms')
  expect(screen.queryByText('Request size')).not.toBeInTheDocument()
  expect(screen.queryByText('Request class')).not.toBeInTheDocument()
})

it('omits hidden mobile columns without removing recorded zeroes from the log details', async () => {
  const user = userEvent.setup()
  renderLogs({
    enhanced: true,
    visibility: {
      request_size: false,
      request_class: false,
      queue_wait_ms: false,
    },
    logs: [
      logWithQueue({
        mode: 'enforce',
        class: 'large',
        body_bytes: 128,
        declared_bytes: 0,
        wait_ms: 0,
      }),
    ],
  })
  expect(
    screen.queryByText(/^(Request size|Request class|Queue wait)$/)
  ).toBeNull()
  await user.click(screen.getByTitle('Click to view full details'))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText('Large')).toBeVisible()
  expect(dialog.getByText('128 B')).toBeVisible()
  expect(dialog.getByText('0 B')).toBeVisible()
  expect(dialog.getByText('No wait (0 ms)')).toBeVisible()
})

it('reformats the same mobile queue measurements when the interface language changes', async () => {
  renderLogs({
    enhanced: true,
    logs: [
      logWithQueue({
        mode: 'enforce',
        class: 'large',
        body_bytes: 1_200_000,
        wait_ms: 1234,
      }),
    ],
  })
  const original = i18next.language
  try {
    for (const [language, size, wait] of [
      ['en', '1.2 MB', '1,234 ms'],
      ['fr', '1,2 MB', '1 234 ms'],
      ['zhCN', '1.2 MB', '1,234 ms'],
      ['ru', '1,2 MB', '1 234 ms'],
      ['zhTW', '1.2 MB', '1,234 ms'],
      ['vi', '1,2 MB', '1.234 ms'],
      ['ja', '1.2 MB', '1,234 ms'],
      ['not a language', '1.2 MB', '1,234 ms'],
    ]) {
      await act(async () => {
        await i18next.changeLanguage(language)
      })
      expect(screen.getByText(size)).toBeVisible()
      expect(screen.getByText(wait)).toBeVisible()
    }
  } finally {
    await act(async () => {
      await i18next.changeLanguage(original)
    })
  }
})

it('labels a no-output upstream failure apart from other errors', () => {
  const errorLog = { ...log, type: 5, quota: 0, content: 'status_code=500' }
  renderLogs({
    logs: [
      { ...errorLog, id: 11 },
      {
        ...errorLog,
        id: 12,
        content: 'status_code=400, Invalid signature',
        other: JSON.stringify({ empty_failure: true }),
      },
    ],
  })
  expect(screen.getAllByText('Error')).toHaveLength(1)
  expect(screen.getAllByText('No-output failure')).toHaveLength(1)
})
