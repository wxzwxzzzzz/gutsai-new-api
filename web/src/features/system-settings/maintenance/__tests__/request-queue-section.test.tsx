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
            bypassed: 58,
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

const groups = () => screen.getByRole('textbox', { name: /Dedicated groups/ })
const channels = () =>
  screen.getByRole('textbox', { name: /Allowed Sub2API channel IDs/ })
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

  it('explains the separate queue limits and the scope of memory protection on their controls', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    renderQueue()
    const concurrency = await screen.findByRole('spinbutton', {
      name: 'Global concurrency',
    })
    expect(concurrency).toHaveAccessibleDescription(
      /Medium and large queues have separate concurrency and waiting limits\./
    )
    expect(
      screen.getByRole('switch', { name: /Reduce large request/ })
    ).toHaveAccessibleDescription(
      'Memory protection uses this host and the New API container, not a separate upstream container.'
    )
  })

  it('requires both lists in observe mode and saves the normalized option once with defaults', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce(snapshot())
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    const { user } = renderQueue()
    await user.click(await screen.findByRole('radio', { name: 'Off' }))
    await user.keyboard('{ArrowRight}')
    expect(
      screen.getByRole('radio', { name: 'Observe (no queue)' })
    ).toBeChecked()
    expect(groups()).toBeRequired()
    await user.click(save())
    await waitFor(() => expect(groups()).toBeInvalid())
    expect(channels()).toBeInvalid()
    expect(groups()).toHaveAttribute('aria-invalid', 'true')
    expect(channels()).toHaveAttribute('aria-invalid', 'true')
    expect(put).not.toHaveBeenCalled()
    await user.type(groups(), '  pro, team ')
    await user.type(channels(), ' 1, 42 ')
    const config: RequestQueueConfig = {
      mode: 'observe',
      groups: ['pro', 'team'],
      channel_ids: [1, 42],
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
    expect(groups()).toHaveValue('pro, team')
    expect(
      screen.getByRole('definition', { name: 'Effective concurrency (large)' })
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
    const perUser = screen.getByLabelText('Per-user concurrency')
    fireEvent.change(medium, { target: { value: '64' } })
    fireEvent.change(perUser, { target: { value: '3' } })
    await user.clear(screen.getByLabelText('Max wait (seconds)'))
    await user.click(save())
    expect(await screen.findByText('Enter a whole number')).toBeVisible()
    expect(put).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Max wait (seconds)'), '10')
    await user.click(save())
    await waitFor(() => expect(large).toBeInvalid())
    expect(perUser).toBeInvalid()
    expect(put).not.toHaveBeenCalled()
    fireEvent.change(medium, { target: { value: '12' } })
    fireEvent.change(screen.getByLabelText('Global concurrency'), {
      target: { value: '5' },
    })
    await waitFor(() => expect(large).toBeValid())
    expect(perUser).toBeValid()
  })

  it('refreshes the running mode and metrics without mixing new server values into the draft until reset', async () => {
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValue(
        snapshot(
          {
            mode: 'enforce',
            groups: ['server'],
            channel_ids: [98],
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
      current.getByRole('definition', { name: 'Effective concurrency (large)' })
    ).toHaveTextContent('—')
    const inFlight = within(current.getByLabelText('In flight'))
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
    await user.type(groups(), 'draft, ')
    await user.click(refresh())
    expect(await current.findByText('4,096 MiB')).toBeVisible()
    expect(current.getByText('Enforce')).toBeVisible()
    expect(
      current.getByRole('definition', { name: 'Effective concurrency (large)' })
    ).toHaveTextContent('0')
    expect(current.queryByText('#2035 (2 active)')).not.toBeInTheDocument()
    expect(groups()).toHaveValue('draft, ')
    expect(channels()).toHaveValue('')
    expect(screen.getByLabelText('Medium threshold (MiB)')).toHaveValue(8)
    expect(screen.getByRole('radio', { name: 'Off' })).toBeChecked()
    expect(screen.getByText('Unsaved changes')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(groups()).toHaveValue('server')
    expect(channels()).toHaveValue('98')
    expect(screen.getByLabelText('Medium threshold (MiB)')).toHaveValue(22)
    expect(screen.getByRole('radio', { name: 'Enforce' })).toBeChecked()
    expect(save()).toBeDisabled()
  })

  it('reformats metrics across languages without grouping the user ID or discarding edits', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot())
    const { user } = renderQueue()
    await user.type(
      await screen.findByRole('textbox', { name: /Dedicated groups/ }),
      'draft'
    )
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
    expect(groups()).toHaveValue('draft')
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
        snapshot({ groups: ['other'] }, { available_mib: 256 })
      )
    const { user, unmount } = renderQueue()
    const toggle = await screen.findByRole('switch', {
      name: 'Auto refresh (5s)',
    })
    await user.type(groups(), 'custom')
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
    await tick()
    expect(get).toHaveBeenCalledTimes(1)
    await user.click(toggle)
    await tick()
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed')
    expect(groups()).toHaveValue('custom')
    expect(screen.getByText('42.25 ms')).toBeVisible()
    await tick()
    expect(await screen.findByText('256 MiB')).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(groups()).toHaveValue('custom')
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
          groups: ['private'],
          channel_ids: [2],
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
      name: /Reduce large request/,
    })
    expect(guard).not.toBeChecked()
    await user.click(guard)
    await user.click(screen.getByRole('radio', { name: 'Off' }))
    await user.clear(groups())
    await user.clear(channels())
    await user.click(save())
    expect(
      await screen.findByRole('button', { name: 'Saving...' })
    ).toBeDisabled()
    expect(groups()).toBeDisabled()
    rejectSave({ data: { success: false, message: 'Rejected setting' } })
    await waitFor(() => expect(save()).toBeEnabled())
    expect(guard).toBeChecked()
    expect(groups()).toHaveValue('')
    expect(screen.getByText('Unsaved changes')).toBeVisible()
    await user.click(save())
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(put.mock.calls[1][1]).toEqual(put.mock.calls[0][1])
    await waitFor(() => expect(save()).toBeDisabled())
    expect(groups()).not.toBeRequired()
  })
})
