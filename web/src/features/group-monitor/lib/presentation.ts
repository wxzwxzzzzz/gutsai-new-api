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
import type { TFunction } from 'i18next'
import { Activity, CircleAlert, CircleCheck, Info } from 'lucide-react'

import {
  formatLatency,
  formatThroughput,
  formatUptimePct,
} from '@/features/performance-metrics/lib/format'

import { WINDOW_MINUTES, type MonitorGroup, type MonitorState } from '../api'

export const statusStyles = {
  good: {
    variant: 'success',
    icon: CircleCheck,
    bar: 'bg-success',
    tint: 'bg-success/10',
    ink: 'text-[color-mix(in_oklab,var(--success)_68%,var(--foreground))]',
  },
  warn: {
    variant: 'warning',
    icon: Activity,
    bar: 'bg-warning',
    tint: 'bg-warning/10',
    ink: 'text-[color-mix(in_oklab,var(--warning)_63%,var(--foreground))]',
  },
  bad: {
    variant: 'danger',
    icon: CircleAlert,
    bar: 'bg-destructive',
    tint: 'bg-destructive/10',
    ink: 'text-[color-mix(in_oklab,var(--destructive)_70%,var(--foreground))]',
  },
  insufficient: {
    variant: 'neutral',
    icon: Info,
    bar: 'bg-muted-foreground/25',
    tint: 'bg-muted/60',
    ink: 'text-muted-foreground',
  },
  empty: {
    variant: 'neutral',
    icon: Info,
    bar: 'bg-muted-foreground/25',
    tint: 'bg-muted/60',
    ink: 'text-muted-foreground',
  },
} as const

export function stateLabel(state: MonitorState, t: TFunction): string {
  switch (state) {
    case 'good':
      return t('Operational')
    case 'warn':
      return t('Fluctuating')
    case 'bad':
      return t('Disrupted')
    case 'insufficient':
      return t('Insufficient samples')
    case 'empty':
      return t('No traffic')
  }
}

export function hasIssue(item: { state: MonitorState }): boolean {
  return item.state === 'warn' || item.state === 'bad'
}

export function successRate(point: MonitorGroup['series'][number]): string {
  if (point.state === 'empty' || point.state === 'insufficient') return '—'
  return formatUptimePct(point.success_rate ?? Number.NaN)
}

export function formatMetrics(
  item: MonitorGroup | MonitorGroup['models'][number]
) {
  const available = item.state !== 'empty' && item.state !== 'insufficient'
  return {
    rate: successRate(item),
    ttft: available ? formatLatency(item.avg_ttft_ms ?? Number.NaN) : '—',
    latency: available ? formatLatency(item.avg_latency_ms ?? Number.NaN) : '—',
    tps: available
      ? formatThroughput(item.avg_tps ?? Number.NaN).replace(' t/s', '')
      : '—',
  }
}

// One set of minute boundaries for the entire response, never the browser clock.
export function formatMonitorWindow(start: number, locale?: string) {
  const timeZone = 'Asia/Shanghai'
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    month: '2-digit',
    day: '2-digit',
  })
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const end = start + WINDOW_MINUTES * 60
  const times = Array.from({ length: WINDOW_MINUTES + 1 }, (_, index) =>
    time.format((start + index * 60) * 1000)
  )
  const startDay = date.format(start * 1000)
  const endDay = date.format(end * 1000)
  const range =
    startDay === endDay
      ? `${times[0]} – ${times[WINDOW_MINUTES]}`
      : `${startDay} ${times[0]} – ${endDay} ${times[WINDOW_MINUTES]}`
  const updateTime = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  return { times, range, updateTime }
}
