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
import { useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { WINDOW_MINUTES, type MonitorGroup } from '../api'
import { stateLabel, statusStyles, successRate } from '../lib/presentation'

type MinuteStripProps = {
  group: MonitorGroup
  times: string[]
  showSamples: boolean
  stale: boolean
}

export function MinuteStrip(props: MinuteStripProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [index, setIndex] = useState(WINDOW_MINUTES - 1)
  const [open, setOpen] = useState(false)
  const point = props.group.series[index]
  const time = `${props.times[index]} – ${props.times[index + 1]}`
  const rate = successRate(point)
  const details = [stateLabel(point.state, t)]
  if (rate !== '—') details.push(rate)
  if (props.showSamples && point.sample_count !== undefined) {
    details.push(
      t('Samples: {{samples}}', {
        samples: formatNumber(point.sample_count, locale),
      })
    )
  }
  const value = details.join(' · ')

  function select(minute: number) {
    setIndex(Math.max(0, Math.min(WINDOW_MINUTES - 1, minute)))
    setOpen(true)
  }

  function inspect(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width) {
      select(
        Math.floor(((event.clientX - rect.left) / rect.width) * WINDOW_MINUTES)
      )
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const keys: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      Home: 0,
      End: WINDOW_MINUTES - 1,
    }
    if (event.key === 'Escape') setOpen(false)
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault()
      select(keys[event.key])
    }
  }

  return (
    <div>
      <Tooltip open={open} trackCursorAxis='x'>
        <TooltipTrigger
          closeOnClick={false}
          render={
            <div
              role='slider'
              tabIndex={0}
              aria-label={t(
                '{{group}} minute status. Use the arrow keys to navigate.',
                { group: props.group.group }
              )}
              aria-valuemin={1}
              aria-valuemax={WINDOW_MINUTES}
              aria-valuenow={index + 1}
              aria-valuetext={`${time} · ${value}`}
              className='focus-visible:outline-ring grid h-6 cursor-crosshair touch-pan-y grid-cols-[repeat(60,minmax(0,1fr))] gap-px rounded-sm outline-offset-2 select-none focus-visible:outline-2 @md:h-7 @md:gap-0.5'
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKeyDown}
              onPointerDown={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                inspect(event)
              }}
              onPointerMove={inspect}
              onPointerLeave={(event) => {
                if (event.pointerType !== 'touch') setOpen(false)
              }}
              onPointerCancel={() => setOpen(false)}
              onClick={inspect}
            />
          }
        >
          {props.group.series.map((minute, i) => (
            <span
              key={props.times[i]}
              aria-hidden='true'
              className={cn(
                'rounded-[1.5px] @md:rounded-[2.5px]',
                statusStyles[minute.state].bar,
                open && i !== index && 'opacity-60',
                open &&
                  i === index &&
                  'outline-foreground outline-1 outline-offset-1'
              )}
            />
          ))}
        </TooltipTrigger>
        <TooltipContent
          role='tooltip'
          className='pointer-events-none flex-col items-start gap-1 tabular-nums'
        >
          <strong>{time}</strong>
          <span className='flex items-center gap-1.5'>
            <span
              aria-hidden='true'
              className={cn(
                'size-2 shrink-0 rounded-full',
                statusStyles[point.state].bar
              )}
            />
            {value}
          </span>
        </TooltipContent>
      </Tooltip>
      <div className='text-muted-foreground mt-1.5 flex justify-between text-[10px] @md:text-[11px]'>
        <span>
          {props.stale
            ? props.times[0]
            : t('{{count}} minutes ago', { count: WINDOW_MINUTES })}
        </span>
        <span>{props.stale ? props.times[WINDOW_MINUTES] : t('Now')}</span>
      </div>
    </div>
  )
}
