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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { toIntlLocale } from '@/i18n/languages'

import type { MonitorGroup } from '../api'
import { MinuteStrip } from '../components/MinuteStrip'
import { formatMonitorWindow } from '../lib/presentation'

function renderStrip(showSamples = false) {
  const group: MonitorGroup = {
    group: 'Alpha',
    state: 'warn',
    success_rate: 80,
    avg_ttft_ms: null,
    avg_latency_ms: 20,
    avg_tps: null,
    series: Array.from({ length: 60 }, () => ({
      state: 'empty',
      success_rate: null,
    })),
    models: [],
  }
  group.series[0] = { state: 'bad', success_rate: 0, sample_count: 1234 }
  group.series[1] = {
    state: 'insufficient',
    success_rate: null,
    sample_count: 3,
  }
  group.series[59] = { state: 'good', success_rate: 99.99, sample_count: 10000 }
  const { times } = formatMonitorWindow(
    Date.parse('2026-12-23T07:37:00Z') / 1000,
    'en'
  )
  render(
    <MinuteStrip
      group={group}
      times={times}
      showSamples={showSamples}
      stale={false}
    />
  )
  return screen.getByRole('slider', { name: /Alpha minute status/ })
}

afterEach(async () => {
  await i18next.changeLanguage('en')
})

it('offers one keyboard stop for 60 minutes, bounds arrows at each edge and dismisses the tooltip on Escape', async () => {
  const user = userEvent.setup()
  const strip = renderStrip()
  expect(strip).toHaveClass(
    'touch-pan-y',
    'grid-cols-[repeat(60,minmax(0,1fr))]'
  )
  expect(strip.children).toHaveLength(60)
  await user.tab()
  expect(strip).toHaveFocus()
  expect(strip).toHaveAttribute('aria-valuenow', '60')
  expect(await screen.findByRole('tooltip')).toHaveTextContent('16:36 – 16:37')
  await user.keyboard('{Home}{ArrowLeft}')
  expect(strip).toHaveAttribute('aria-valuenow', '1')
  expect(strip).toHaveAttribute(
    'aria-valuetext',
    '15:37 – 15:38 · Disrupted · 0.00%'
  )
  await user.keyboard('{ArrowRight}')
  expect(strip).toHaveAttribute(
    'aria-valuetext',
    '15:38 – 15:39 · Insufficient samples'
  )
  await user.keyboard('{End}{ArrowRight}')
  expect(strip).toHaveAttribute(
    'aria-valuetext',
    '16:36 – 16:37 · Operational · 99.99%'
  )
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  )
  expect(strip).toHaveFocus()
})

it('inspects a hovered minute and keeps a tapped minute visible after touch release until blur', async () => {
  const strip = renderStrip(true)
  vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(10, 20, 300, 24)
  )
  fireEvent.pointerMove(strip, { pointerType: 'mouse', clientX: 160 })
  expect(strip).toHaveAttribute('aria-valuetext', '16:07 – 16:08 · No traffic')
  fireEvent.pointerLeave(strip, { pointerType: 'mouse' })
  fireEvent.pointerDown(strip, { pointerType: 'touch', clientX: 12 })
  fireEvent.pointerLeave(strip, { pointerType: 'touch' })
  expect(strip).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Samples: 1,234')
  fireEvent.blur(strip)
  await waitFor(() =>
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  )
})

it('reformats admin counts when switching languages and accepts all interface locale codes or a fallback', async () => {
  const strip = renderStrip(true)
  expect(strip.getAttribute('aria-valuetext')).toContain('Samples: 10,000')
  for (const language of [
    'zhCN',
    'zhTW',
    'fr',
    'ja',
    'ru',
    'vi',
    'en',
    'not_a_locale',
  ]) {
    await act(() => i18next.changeLanguage(language))
    const { times } = formatMonitorWindow(
      Date.parse('2026-12-23T07:37:00Z') / 1000,
      toIntlLocale(language)
    )
    expect(times[0]).toContain('15:37')
    expect(strip.getAttribute('aria-valuetext')).toMatch(/Samples: 10[,.\s]000/)
    if (language === 'fr') {
      expect(strip.getAttribute('aria-valuetext')).toContain('10\u202f000')
    }
  }
})
