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
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { GroupMonitor } from '..'
import type { MonitorGroup } from '../api'

const unavailable = {
  state: 'empty',
  success_rate: null,
  avg_ttft_ms: null,
  avg_latency_ms: null,
  avg_tps: null,
} as const

const metrics = {
  state: 'good',
  success_rate: 97.5,
  avg_ttft_ms: 663,
  avg_latency_ms: 1240,
  avg_tps: 102.8,
} as const

function group(
  name: string,
  overrides: Partial<MonitorGroup> = {}
): MonitorGroup {
  return {
    group: name,
    ...metrics,
    series: Array.from({ length: 60 }, () => ({
      state: 'empty',
      success_rate: null,
    })),
    models: [{ model: 'model-a', ...metrics }],
    ...overrides,
  }
}

function snapshot(groups: MonitorGroup[], flags = {}) {
  return {
    data: {
      success: true,
      data: {
        enabled: true,
        collecting: true,
        window_start: Date.parse('2026-12-22T15:35:00Z') / 1000,
        window_end: Date.parse('2026-12-22T16:35:00Z') / 1000,
        updated_at: Date.parse('2026-12-22T16:35:39Z') / 1000,
        groups,
        ...flags,
      },
    },
  }
}

const redirectToError = vi.fn()
let client: ReturnType<typeof createAppQueryClient>

beforeEach(() => {
  client = createAppQueryClient(redirectToError)
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'a', role: ROLE.USER })
})

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

function renderPage() {
  return render(
    <QueryClientProvider client={client}>
      <GroupMonitor />
    </QueryClientProvider>
  )
}

describe('group monitor', () => {
  it('uses one scoped snapshot in server order and displays the actual cross-day Beijing window', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValue(snapshot([group('Z'), group('A')]))
    renderPage()
    expect(screen.getByText('Loading...')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveAttribute(
      'aria-busy',
      'true'
    )
    const list = await screen.findByRole('region', { name: 'Monitored groups' })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith(
      '/api/user/group-monitor',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(list).toHaveClass(
      'grid-cols-1',
      '@min-[44rem]/content:grid-cols-2',
      'items-start'
    )
    expect(
      within(list)
        .getAllByRole('heading')
        .map((h) => h.textContent)
    ).toEqual(['Z', 'A'])
    expect(
      screen.getByText('12/22 23:35 – 12/23 00:35 · Beijing time')
    ).toBeVisible()
    const card = within(screen.getByRole('article', { name: 'Z' }))
    expect(card.getByText('Updated at 00:35:39')).toBeVisible()
    for (const text of ['97.50%', '663ms', '1.24s', '102.8', 't/s']) {
      expect(card.getByText(text)).toBeVisible()
    }
  })

  it('filters by affected groups or models, not individual minutes or insufficient samples', async () => {
    const user = userEvent.setup()
    const healthy = group('Healthy window')
    healthy.series[0] = { state: 'bad', success_rate: 0 }
    vi.spyOn(api, 'get').mockResolvedValue(
      snapshot([
        healthy,
        group('Some issues', {
          models: [
            { ...metrics, model: 'slow', state: 'warn', success_rate: 78 },
            { ...unavailable, model: 'cold', state: 'insufficient' },
          ],
        }),
        group('Down', { state: 'bad', success_rate: 0, models: [] }),
        group('Too few', { ...unavailable, state: 'insufficient' }),
      ])
    )
    renderPage()
    const filter = await screen.findByRole('button', { name: 'Issues only 2' })
    await user.click(filter)
    expect(filter).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.getByRole('article', { name: 'Down' })).toHaveTextContent(
      '0.00%'
    )
    expect(
      screen.getByRole('article', { name: 'Some issues' })
    ).toHaveTextContent('Affected models: 1')
    expect(screen.getByText('No models available')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'All groups 4' }))
    expect(screen.getAllByRole('article')).toHaveLength(4)
  })

  it('expands a long model name with its own metrics by keyboard, and preserves expansion across filters', async () => {
    const user = userEvent.setup()
    const model = 'long/'.repeat(24)
    vi.spyOn(api, 'get').mockResolvedValue(
      snapshot([
        group('Demo', {
          models: [
            {
              ...metrics,
              model,
              avg_tps: null,
              avg_ttft_ms: null,
              success_rate: 92.42,
              avg_latency_ms: 850,
              sample_count: 777,
            },
          ],
        }),
      ])
    )
    renderPage()
    const button = await screen.findByRole('button', {
      name: /Expand all models/,
    })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    button.focus()
    await user.keyboard('{Enter}')
    const table = await screen.findByRole('table', {
      name: 'Model metrics for Demo',
    })
    expect(within(table).getByText(model)).toHaveClass('wrap-anywhere')
    expect(table).toHaveTextContent('92.42%')
    expect(table).toHaveTextContent('850ms')
    expect(within(table).getAllByText('—')).toHaveLength(2)
    expect(table).not.toHaveTextContent('777')
    await user.click(screen.getByRole('button', { name: 'Issues only 0' }))
    expect(
      screen.getByText('No groups or models match this filter')
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'All groups 1' }))
    expect(
      screen.getByRole('button', { name: /Collapse models/ })
    ).toHaveAttribute('aria-expanded', 'true')
  })

  it.each([
    [{ enabled: false, collecting: false }, 'Group monitoring is disabled'],
    [{ collecting: false }, 'Performance data collection is paused'],
    [{}, 'No groups are available for monitoring'],
  ])(
    'shows a distinct non-error state for %j and never invents groups',
    async (flags, message) => {
      vi.spyOn(api, 'get').mockResolvedValue(snapshot([], flags))
      renderPage()
      expect(await screen.findByText(message)).toBeVisible()
      expect(screen.queryByRole('article')).not.toBeInTheDocument()
    }
  )

  it('explains cold-start gaps and never shows a made-up rate for an empty group', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(
      snapshot([group('New', unavailable)])
    )
    renderPage()
    const card = await screen.findByRole('article')
    expect(within(card).getByText('No traffic')).toBeVisible()
    expect(within(card).getAllByText('—')).toHaveLength(4)
    expect(card).not.toHaveTextContent('%')
    expect(screen.getByText(/After a restart/)).toBeVisible()
  })

  it('rejects a short series instead of fabricating minutes and retries in place', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot([group('Incomplete', { series: [] })]))
      .mockResolvedValue(snapshot([group('Full')]))
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('article', { name: 'Full' })).toBeVisible()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('preserves the last reading with a stale warning through an HTTP 500 and removes it after recovery', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot([group('Old')]))
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValue(snapshot([group('New')]))
    renderPage()
    await screen.findByRole('article')
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    await user.click(refresh)
    expect(await screen.findByRole('alert')).toHaveTextContent(/out of date/)
    expect(redirectToError).not.toHaveBeenCalled()
    expect(screen.getByRole('article', { name: 'Old' })).toHaveTextContent(
      '97.50%'
    )
    expect(screen.queryByText('Now')).not.toBeInTheDocument()
    await user.click(refresh)
    expect(await screen.findByRole('article', { name: 'New' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('removes previously visible readings if a refresh loses access', async () => {
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce(snapshot([group('Old')]))
      .mockRejectedValueOnce({ response: { status: 403 } })
    renderPage()
    await screen.findByRole('article')
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(
      await screen.findByText('Could not load group metrics')
    ).toBeVisible()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('shows admin samples, then clears the snapshot immediately on an account switch', async () => {
    useAuthStore
      .getState()
      .auth.setUser({ id: 1, username: 'a', role: ROLE.ADMIN })
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce(
        snapshot([
          group('Admin only', {
            sample_count: 1250,
            models: [{ ...metrics, model: 'private', sample_count: 312 }],
          }),
        ])
      )
      .mockResolvedValue(snapshot([group('Public', { sample_count: 999 })]))
    renderPage()
    await userEvent.click(
      await screen.findByRole('button', { name: /Expand all models/ })
    )
    expect(screen.getByText('Samples: 1,250')).toBeVisible()
    expect(await screen.findByText('Samples: 312')).toBeVisible()
    act(() =>
      useAuthStore
        .getState()
        .auth.setUser({ id: 2, username: 'b', role: ROLE.USER })
    )
    expect(screen.queryByText('Admin only')).not.toBeInTheDocument()
    expect(await screen.findByRole('article', { name: 'Public' })).toBeVisible()
    expect(screen.queryByText(/Samples: \d/)).not.toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('polls every 30 seconds only in the foreground, refreshes on return and stops on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValue(snapshot([group('Active')]))
    const page = renderPage()
    await screen.findByRole('article')
    await act(() => vi.advanceTimersByTimeAsync(29_999))
    expect(get).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(get).toHaveBeenCalledTimes(2)
    act(() => focusManager.setFocused(false))
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(get).toHaveBeenCalledTimes(2)
    await act(async () => {
      focusManager.setFocused(true)
    })
    expect(get).toHaveBeenCalledTimes(3)
    page.unmount()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(get).toHaveBeenCalledTimes(3)
  })
})
