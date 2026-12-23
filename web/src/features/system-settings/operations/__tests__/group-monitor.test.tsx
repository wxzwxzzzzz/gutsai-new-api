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
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { MonitoringSettingsSection } from '../../integrations/monitoring-settings-section'
import {
  DEFAULT_GROUP_MONITOR,
  parseGroupMonitorOption,
} from '../lib/group-monitor'

const defaults = {
  'perf_metrics_setting.enabled': true,
  'perf_metrics_setting.flush_interval': 5,
  'perf_metrics_setting.bucket_time': 'hour',
  'perf_metrics_setting.retention_days': 0,
  GutsGroupMonitor: DEFAULT_GROUP_MONITOR,
} as const

let client: QueryClient

function Settings(props: { saved?: string }) {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  return (
    <QueryClientProvider client={client}>
      <SettingsPageProvider actionsContainer={actions}>
        <div ref={setActions} />
        <MonitoringSettingsSection
          defaultValues={{
            ...defaults,
            GutsGroupMonitor: props.saved ?? DEFAULT_GROUP_MONITOR,
          }}
        />
      </SettingsPageProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: ['auto', 'bad ', 'A', 'B', 'B'] },
  })
  vi.spyOn(api, 'put').mockResolvedValue({ data: { success: true } })
})

afterEach(() => {
  cleanup()
  client.clear()
})

describe('group monitor settings', () => {
  it('starts enabled for all available groups and adds only eligible groups once in the selected order', async () => {
    const user = userEvent.setup()
    render(<Settings />)
    expect(screen.getByRole('switch', { name: 'Group monitor' })).toBeChecked()
    expect(screen.getByText('All available groups')).toBeVisible()
    const input = screen.getByRole('combobox', {
      name: 'Visible groups and order',
    })
    await waitFor(() => expect(input).toBeEnabled())
    await user.click(input)
    const choices = await screen.findAllByRole('option')
    expect(choices.map((item) => item.textContent)).toEqual(['A', 'B'])
    await user.click(choices[1])
    await user.click(input)
    expect(await screen.findAllByRole('option')).toHaveLength(1)
    await user.click(screen.getByRole('option', { name: 'A' }))
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/option/', {
        key: 'GutsGroupMonitor',
        value: '{"enabled":true,"groups":["B","A"]}',
      })
    )
    expect(api.put).toHaveBeenCalledTimes(1)
  })

  it('reorders from the keyboard, keeps unavailable entries, and preserves the list while switched off', async () => {
    const user = userEvent.setup()
    render(<Settings saved='{"enabled":true,"groups":["A","old"]}' />)
    const handle = screen.getByRole('button', { name: 'Drag old to reorder' })
    handle.focus()
    await user.keyboard('{ArrowUp}')
    expect(handle).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Move old up' })).toBeDisabled()
    await user.click(screen.getByRole('switch', { name: 'Group monitor' }))
    expect(
      screen.queryByRole('combobox', { name: 'Visible groups and order' })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/option/', {
        key: 'GutsGroupMonitor',
        value: '{"enabled":false,"groups":["old","A"]}',
      })
    )
  })

  it('requires confirmation before clearing the final allowed group and returns focus to the picker', async () => {
    const user = userEvent.setup()
    render(<Settings saved='{"enabled":true,"groups":["A"]}' />)
    await user.click(screen.getByRole('button', { name: 'Remove A' }))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Remove A' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Remove A' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(
        screen.getByRole('combobox', { name: 'Visible groups and order' })
      ).toHaveFocus()
    )
    expect(screen.getByText('All available groups')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/option/', {
        key: 'GutsGroupMonitor',
        value: DEFAULT_GROUP_MONITOR,
      })
    )
  })

  it('changes collection independently without rewriting semantically unchanged monitor JSON', async () => {
    const user = userEvent.setup()
    render(<Settings saved='{"groups": ["B"], "enabled": true}' />)
    await user.click(
      screen.getByRole('switch', { name: 'Enable model performance metrics' })
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enable model performance metrics to collect monitor data.'
    )
    expect(screen.getByRole('switch', { name: 'Group monitor' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/option/', {
        key: 'perf_metrics_setting.enabled',
        value: false,
      })
    )
    expect(api.put).toHaveBeenCalledTimes(1)
  })

  it('never widens invalid saved settings and only repairs them when the operator explicitly resets', async () => {
    const user = userEvent.setup()
    render(<Settings saved='{"enabled":true,"groups":null}' />)
    expect(screen.getByRole('alert')).toHaveTextContent('invalid')
    expect(screen.queryByText('All available groups')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    expect(api.put).not.toHaveBeenCalled()
    await user.click(
      screen.getByRole('button', { name: 'Reset and disable monitoring' })
    )
    await user.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/option/', {
        key: 'GutsGroupMonitor',
        value: '{"enabled":false,"groups":[]}',
      })
    )
  })

  it('keeps the existing allowlist during a group lookup failure and enables adding after retry', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'))
    render(<Settings saved='{"enabled":true,"groups":["A"]}' />)
    await screen.findByText('Could not load groups')
    expect(screen.getByRole('button', { name: 'Remove A' })).toBeVisible()
    const picker = screen.getByRole('combobox', {
      name: 'Visible groups and order',
    })
    expect(picker).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(picker).toBeEnabled())
  })

  it('retries a failed option write without losing the unsaved selection', async () => {
    vi.mocked(api.put).mockResolvedValueOnce({
      data: { success: false, message: 'rejected' },
    })
    const user = userEvent.setup()
    render(<Settings saved='{"enabled":false,"groups":["A"]}' />)
    await user.click(screen.getByRole('switch', { name: 'Group monitor' }))
    const save = screen.getByRole('button', { name: 'Save Changes' })
    await user.click(save)
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2))
    expect(api.put).toHaveBeenLastCalledWith('/api/option/', {
      key: 'GutsGroupMonitor',
      value: '{"enabled":true,"groups":["A"]}',
    })
  })
})

describe('monitor option contract', () => {
  it('allows up to 256 distinct names of 64 Unicode characters', () => {
    const groups = Array.from({ length: 256 }, (_, i) => String(i))
    groups[0] = '🔵'.repeat(64)
    expect(
      parseGroupMonitorOption(JSON.stringify({ enabled: true, groups }))
    ).toEqual({ enabled: true, groups })
    expect(
      parseGroupMonitorOption(
        JSON.stringify({ enabled: true, groups: [...groups, 'extra'] })
      )
    ).toBeNull()
  })

  it.each([
    '',
    'auto',
    ' A',
    'A ',
    'A\u0000B',
    'A\u2028B',
    'A\nB',
    'x'.repeat(65),
  ])(
    'rejects an invalid name %j without falling back to all groups',
    (name) => {
      expect(
        parseGroupMonitorOption(
          JSON.stringify({ enabled: true, groups: [name] })
        )
      ).toBeNull()
    }
  )

  it.each([
    '{',
    '{}',
    '{"enabled":"true","groups":[]}',
    '{"enabled":true,"groups":["A","A"]}',
    '{"enabled":true}',
    '{"enabled":false,"groups":null}',
  ])('rejects a missing or invalid allowlist: %s', (raw) => {
    expect(parseGroupMonitorOption(raw)).toBeNull()
  })
})
