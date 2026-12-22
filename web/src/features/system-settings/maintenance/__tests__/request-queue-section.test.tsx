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
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import type {
  RequestQueueConfig,
  RequestQueueSnapshot,
} from '../lib/request-queue'
import { RequestQueueSection } from '../request-queue-section'

function snapshot(
  config: Partial<RequestQueueConfig> = {},
  stats: Partial<RequestQueueSnapshot['stats']> = {}
) {
  return {
    data: {
      success: true,
      data: {
        request_queue: {
          config,
          stats: {
            active: 10,
            waiting: 7,
            waiting_users: 5,
            admitted: 1294,
            rejected: 9,
            cancelled: 6,
            timed_out: 12,
            average_wait_ms: 42.25,
            available_mib: -1,
            effective_limit: 0,
            normal: 4,
            medium: 3,
            large: 2,
            unknown: 1,
            top_user_id: 2035,
            top_active: 2,
            ...stats,
          },
        },
      },
    },
  }
}

function QueuePage() {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const [status, setStatus] = useState<HTMLSpanElement | null>(null)
  return (
    <SettingsPageProvider
      actionsContainer={actions}
      titleStatusContainer={status}
    >
      <div ref={setActions} />
      <span ref={setStatus} />
      <RequestQueueSection />
    </SettingsPageProvider>
  )
}

function renderQueue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <QueuePage />
    </QueryClientProvider>
  )
  return { user: userEvent.setup(), unmount: view.unmount }
}

const globalLimit = () =>
  screen.getByRole('spinbutton', { name: 'Global concurrency' })
const perUser = () =>
  screen.getByRole('spinbutton', { name: 'Default per-user concurrency' })
const save = () => screen.getByRole('button', { name: 'Save Changes' })
const refresh = () => screen.getByRole('button', { name: 'Refresh' })

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await i18next.changeLanguage('en')
})

describe('request queue settings', () => {
  it('does not offer to save defaults if the queue snapshot is missing, and retries the stats endpoint', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce({ data: { success: true, data: {} } })
      .mockResolvedValue(snapshot())
    const { user } = renderQueue()
    expect(screen.getByText('Loading...')).toBeVisible()
    expect(await screen.findByText('Failed to load settings')).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Save Changes' })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('radio', { name: 'Off' })).toBeChecked()
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/performance/stats',
      '/api/performance/stats',
    ])
    expect(save()).toBeDisabled()
  })

  it('describes a single fair queue and distinguishes the memory budgets from concurrency limits', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    renderQueue()
    const modes = await screen.findByRole('radiogroup', { name: 'Mode' })
    expect(modes).toHaveAccessibleDescription(
      /all accounts share one fair queue/i
    )
    expect(modes).toHaveAccessibleDescription(/Non-model requests never queue/)
    expect(globalLimit()).toHaveAccessibleDescription(
      /across all request sizes/
    )
    expect(perUser()).toHaveAccessibleDescription(
      /all their API keys and models/
    )
    expect(screen.getByLabelText('Max waiting requests (total)')).toHaveValue(
      10
    )
    expect(
      screen.getByLabelText('Medium threshold (MiB)')
    ).toHaveAccessibleDescription(/memory budget/)
    expect(
      screen.getByRole('switch', {
        name: 'Adapt concurrency to memory pressure',
      })
    ).toHaveAccessibleDescription(
      /host and New API container separately.*ordinary requests.*swap/i
    )
  })

  it('shows host and container headroom separately and distinguishes a pause from a disabled limit', async () => {
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(
        snapshot(
          { mode: 'enforce', max_concurrent: 8 },
          {
            host_available_mib: 4096,
            container_available_mib: 896,
            effective_total: 8,
            effective_heavy: 7,
            effective_limit: 2,
            body_budget_mib: 179,
          }
        )
      )
      .mockResolvedValue(
        snapshot(
          { mode: 'observe' },
          { host_available_mib: 0, effective_total: 0, effective_heavy: 0 }
        )
      )
    const { user } = renderQueue()
    const load = within(
      await screen.findByRole('group', { name: 'Current load' })
    )
    const metric = (name: string) => load.getByRole('definition', { name })
    expect(metric('Host available memory')).toHaveTextContent('4,096 MiB')
    expect(metric('New API container headroom')).toHaveTextContent('896 MiB')
    expect(metric('Total limit')).toHaveTextContent('8')
    expect(metric('Medium and larger (including unknown)')).toHaveTextContent(
      '7'
    )
    expect(metric('Effective concurrency (large/unknown)')).toHaveTextContent(
      '2'
    )
    expect(metric('Shared body budget')).toHaveTextContent('179 MiB')
    await user.click(refresh())
    await load.findByText('Observe (no queue)')
    expect(metric('Total limit')).toHaveTextContent('—')
    expect(metric('New API container headroom')).toHaveTextContent('—')
    expect(metric('Host available memory')).toHaveTextContent('0 MiB')
  })

  it('accepts an old snapshot without showing routing or bypass controls and saves only the eight current options', async () => {
    const legacy = snapshot()
    const requestQueue = legacy.data.data.request_queue
    Object.assign(requestQueue.config, { groups: ['old'], channel_ids: [42] })
    Object.assign(requestQueue.stats, { bypassed: 58 })
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce(legacy)
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    const { user } = renderQueue()
    await user.click(await screen.findByRole('radio', { name: 'Off' }))
    await user.keyboard('{ArrowRight}')
    expect(
      screen.getByRole('radio', { name: 'Observe (no queue)' })
    ).toBeChecked()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByText('Bypassed')).not.toBeInTheDocument()
    const config: RequestQueueConfig = {
      mode: 'observe',
      medium_mib: 8,
      large_mib: 64,
      max_concurrent: 2,
      per_user: 1,
      max_waiting: 10,
      wait_seconds: 60,
      memory_guard: true,
    }
    get.mockResolvedValue(snapshot(config))
    await user.click(save())
    await waitFor(() => expect(save()).toBeDisabled())
    expect(put).toHaveBeenCalledExactlyOnceWith('/api/option/', {
      key: 'RequestQueueConfig',
      value: JSON.stringify(config),
    })
    expect(
      screen.getByRole('definition', {
        name: 'Effective concurrency (large/unknown)',
      })
    ).toHaveTextContent('—')
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
  })

  it('blocks invalid size and per-user limits and lets the user correct the controlling fields', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    const { user } = renderQueue()
    const medium = await screen.findByLabelText('Medium threshold (MiB)')
    const large = screen.getByLabelText('Large threshold (MiB)')
    expect(globalLimit()).toHaveAttribute('min', '1')
    expect(globalLimit()).toHaveAttribute('max', '1024')
    expect(perUser()).toHaveAttribute('max', '2')
    fireEvent.change(medium, { target: { value: '64' } })
    fireEvent.change(perUser(), { target: { value: '3' } })
    await user.clear(screen.getByLabelText('Max wait (seconds)'))
    await user.click(save())
    expect(await screen.findByText('Enter a whole number')).toBeVisible()
    expect(put).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Max wait (seconds)'), '10')
    await user.click(save())
    await waitFor(() => expect(large).toBeInvalid())
    expect(perUser()).toHaveAttribute('aria-invalid', 'true')
    expect(put).not.toHaveBeenCalled()
    fireEvent.change(medium, { target: { value: '12' } })
    fireEvent.change(globalLimit(), {
      target: { value: '5' },
    })
    await waitFor(() => expect(large).toBeValid())
    expect(perUser()).toBeValid()
    expect(perUser()).toHaveAttribute('max', '5')
  })

  it('saves 1024 globally but rejects 1025 globally and 33 as the default per-user limit', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    const { user } = renderQueue()
    const global = await screen.findByLabelText('Global concurrency')
    expect(global).toHaveAccessibleDescription(
      /Global concurrency accepts 1–1024/
    )
    fireEvent.change(global, { target: { value: '1025' } })
    await user.click(save())
    await waitFor(() => expect(global).toBeInvalid())
    expect(put).not.toHaveBeenCalled()

    fireEvent.change(global, { target: { value: '1024' } })
    expect(perUser()).toHaveAttribute('max', '32')
    fireEvent.change(perUser(), { target: { value: '33' } })
    await user.click(save())
    await waitFor(() => expect(perUser()).toBeInvalid())
    expect(put).not.toHaveBeenCalled()

    fireEvent.change(perUser(), { target: { value: '32' } })
    get.mockResolvedValue(snapshot({ max_concurrent: 1024, per_user: 32 }))
    await user.click(save())
    await waitFor(() => expect(save()).toBeDisabled())
    expect(put).toHaveBeenCalledExactlyOnceWith('/api/option/', {
      key: 'RequestQueueConfig',
      value: JSON.stringify({
        mode: 'off',
        medium_mib: 8,
        large_mib: 64,
        max_concurrent: 1024,
        per_user: 32,
        max_waiting: 10,
        wait_seconds: 60,
        memory_guard: true,
      }),
    })
  })

  it('refreshes the running mode and metrics without mixing new server values into the draft until reset', async () => {
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValue(
        snapshot(
          {
            mode: 'enforce',
            max_concurrent: 9,
            per_user: 4,
            medium_mib: 22,
            memory_guard: false,
          },
          { available_mib: 4096, top_user_id: 0, top_active: 0 }
        )
      )
    const { user } = renderQueue()
    const current = within(
      await screen.findByRole('group', { name: 'Current load' })
    )
    expect(current.getByText('Off')).toBeVisible()
    expect(current.getByText('#2035 (2 active)')).toBeVisible()
    expect(current.getByText('42.25 ms')).toBeVisible()
    expect(current.getByText('1,294')).toBeVisible()
    expect(
      current.getByRole('definition', { name: 'Available memory' })
    ).toHaveTextContent('Unknown')
    expect(
      current.getByRole('definition', {
        name: 'Effective concurrency (large/unknown)',
      })
    ).toHaveTextContent('—')
    const inFlight = within(current.getByLabelText('Running by size'))
    expect(
      inFlight.getByRole('definition', { name: 'Normal' })
    ).toHaveTextContent('4')
    expect(
      inFlight.getByRole('definition', { name: 'Medium' })
    ).toHaveTextContent('3')
    expect(
      inFlight.getByRole('definition', { name: 'Large' })
    ).toHaveTextContent('2')
    expect(
      inFlight.getByRole('definition', { name: 'Unknown' })
    ).toHaveTextContent('1')
    await user.clear(globalLimit())
    await user.type(globalLimit(), '6')
    await user.click(refresh())
    expect(await current.findByText('4,096 MiB')).toBeVisible()
    expect(current.getByText('Enforce')).toBeVisible()
    expect(
      current.getByRole('definition', {
        name: 'Effective concurrency (large/unknown)',
      })
    ).toHaveTextContent('0')
    expect(current.queryByText('#2035 (2 active)')).not.toBeInTheDocument()
    expect(globalLimit()).toHaveValue(6)
    expect(perUser()).toHaveValue(1)
    expect(screen.getByLabelText('Medium threshold (MiB)')).toHaveValue(8)
    expect(screen.getByRole('radio', { name: 'Off' })).toBeChecked()
    expect(screen.getByText('Unsaved changes')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(globalLimit()).toHaveValue(9)
    expect(perUser()).toHaveValue(4)
    expect(screen.getByLabelText('Medium threshold (MiB)')).toHaveValue(22)
    expect(screen.getByRole('radio', { name: 'Enforce' })).toBeChecked()
    expect(save()).toBeDisabled()
  })

  it('reformats metrics across languages without grouping the user ID or discarding edits', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    const { user } = renderQueue()
    const limit = await screen.findByRole('spinbutton', {
      name: 'Global concurrency',
    })
    await user.clear(limit)
    await user.type(limit, '8')
    const counts = {
      zhCN: '1,294',
      zhTW: '1,294',
      en: '1,294',
      ja: '1,294',
      fr: '1\u202f294',
      ru: '1\u00a0294',
      vi: '1.294',
      'invalid locale': (1294).toLocaleString(),
    }
    for (const [language, expected] of Object.entries(counts)) {
      await act(async () => {
        await i18next.changeLanguage(language)
      })
      expect(
        screen.getByRole('definition', { name: 'Admitted' }).textContent
      ).toBe(expected)
      expect(
        screen.getByRole('definition', { name: 'Most active user' })
      ).toHaveTextContent('#2035')
    }
    expect(globalLimit()).toHaveValue(8)
  })

  it('polls only when enabled and retains edits across refresh errors and recovery', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce({
        data: { success: false, message: 'Unavailable' },
      })
      .mockResolvedValue(
        snapshot({ max_concurrent: 12 }, { available_mib: 256 })
      )
    const { user, unmount } = renderQueue()
    const toggle = await screen.findByRole('switch', {
      name: 'Auto refresh (5s)',
    })
    await user.clear(globalLimit())
    await user.type(globalLimit(), '5')
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
    await tick()
    expect(get).toHaveBeenCalledTimes(1)
    await user.click(toggle)
    await tick()
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed')
    expect(globalLimit()).toHaveValue(5)
    expect(screen.getByText('42.25 ms')).toBeVisible()
    await tick()
    expect(await screen.findByText('256 MiB')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(globalLimit()).toHaveValue(5)
    await user.click(toggle)
    await tick()
    expect(get).toHaveBeenCalledTimes(3)
    await user.click(toggle)
    unmount()
    await tick()
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('locks the form during a save and lets a rejected change be retried without losing edits', async () => {
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(
        snapshot({
          mode: 'enforce',
          memory_guard: false,
        })
      )
      .mockResolvedValue(snapshot())
    let rejectSave!: (response: {
      data: { success: boolean; message: string }
    }) => void
    const put = vi
      .spyOn(api, 'put')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          rejectSave = resolve
        })
      )
      .mockResolvedValue({ data: { success: true } })
    const { user } = renderQueue()
    const guard = await screen.findByRole('switch', {
      name: 'Adapt concurrency to memory pressure',
    })
    expect(guard).not.toBeChecked()
    await user.click(guard)
    await user.click(screen.getByRole('radio', { name: 'Off' }))
    await user.clear(globalLimit())
    await user.type(globalLimit(), '7')
    await user.click(save())
    expect(
      await screen.findByRole('button', { name: 'Saving...' })
    ).toBeDisabled()
    expect(globalLimit()).toBeDisabled()
    rejectSave({ data: { success: false, message: 'Rejected setting' } })
    await waitFor(() => expect(save()).toBeEnabled())
    expect(guard).toBeChecked()
    expect(globalLimit()).toHaveValue(7)
    expect(screen.getByText('Unsaved changes')).toBeVisible()
    await user.click(save())
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1][1]).toEqual(put.mock.calls[0][1])
    await waitFor(() => expect(save()).toBeDisabled())
    expect(globalLimit()).toBeEnabled()
  })
})
