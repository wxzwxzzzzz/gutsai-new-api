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
import { ChevronDown, CircleCheck, Gauge, Timer, Zap } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { MonitorGroup } from '../api'
import {
  formatMetrics,
  hasIssue,
  stateLabel,
  statusStyles,
} from '../lib/presentation'
import { MinuteStrip } from './MinuteStrip'
import { ModelMetrics } from './ModelMetrics'

type GroupCardProps = {
  group: MonitorGroup
  times: string[]
  updated: string
  stale: boolean
  showSamples: boolean
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}

export function GroupCard(props: GroupCardProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const label = useId()
  const group = props.group
  const style = statusStyles[group.state]
  const metrics = formatMetrics(group)
  const alerts = group.models.filter(hasIssue).length
  const stats = [
    {
      icon: CircleCheck,
      title: t('Success rate'),
      value: metrics.rate,
      color: style.ink,
    },
    {
      icon: Zap,
      title: t('Average TTFT'),
      value: metrics.ttft,
      color: statusStyles.warn.ink,
    },
    {
      icon: Timer,
      title: t('Average latency'),
      value: metrics.latency,
      color: 'text-info',
    },
    { icon: Gauge, title: t('TPS'), value: metrics.tps, color: 'text-chart-2' },
  ]

  return (
    <Card
      role='article'
      data-card-hover='false'
      aria-labelledby={label}
      className='ring-border @container min-w-0 gap-0 rounded-2xl px-3 pt-3 pb-1.5 sm:px-4 sm:pt-4 sm:pb-2'
    >
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <h3
          id={label}
          className='flex min-w-0 items-center gap-2 text-sm font-bold @md:text-[15px]'
        >
          <span
            aria-hidden='true'
            className={cn('size-2.5 shrink-0 rounded-full', style.bar)}
          />
          <span className='wrap-anywhere'>{group.group}</span>
        </h3>
        <StatusBadge
          variant={style.variant}
          icon={style.icon}
          copyable={false}
          label={stateLabel(group.state, t)}
          className={cn(
            'h-auto shrink-0 px-2 py-0.5 text-xs',
            style.tint,
            style.ink
          )}
        />
      </div>
      <dl className='mt-3 mb-2.5 grid grid-cols-[1fr_1.37fr_1fr_0.92fr] gap-1 text-[10px] @xs:text-[11px] @md:mt-4 @md:mb-3 @md:gap-2 @md:text-xs'>
        {stats.map((stat) => (
          <div
            key={stat.title}
            className='flex min-w-0 flex-col justify-between gap-0.5 wrap-anywhere'
          >
            <dt className='text-muted-foreground flex items-center gap-1 leading-normal'>
              <stat.icon
                aria-hidden='true'
                className={cn('hidden size-3.5 shrink-0 @md:block', stat.color)}
              />
              {stat.title}
            </dt>
            <dd
              className={cn(
                'text-sm leading-snug font-semibold tracking-tight @xs:text-base @md:text-lg',
                stat.icon === CircleCheck && style.ink
              )}
            >
              {stat.value}
              {stat.icon === Gauge && metrics.tps !== '—' && (
                <span className='ml-1 text-[10px] font-medium tracking-normal @md:text-xs'>
                  t/s
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <MinuteStrip
        group={group}
        times={props.times}
        stale={props.stale}
        showSamples={props.showSamples}
      />
      <Collapsible open={props.expanded} onOpenChange={props.onExpandedChange}>
        <div className='mt-1 flex min-h-8 flex-wrap items-center justify-between gap-x-1 text-[11px] @md:text-xs'>
          {group.models.length > 0 ? (
            <CollapsibleTrigger
              render={
                <Button
                  variant='ghost'
                  size='sm'
                  className='-ml-1.5 h-auto min-h-8 max-w-full flex-wrap justify-start gap-1 px-1.5 py-1 text-[11px] whitespace-normal @md:gap-1.5 @md:text-xs'
                />
              }
            >
              <ChevronDown
                aria-hidden='true'
                className={cn('size-3.5', props.expanded && 'rotate-180')}
              />
              {props.expanded ? t('Collapse models') : t('Expand all models')}
              <span className='text-muted-foreground font-normal'>
                {group.models.length === 1
                  ? t('1 model')
                  : t('{{count}} models', { count: group.models.length })}
              </span>
              {alerts > 0 && (
                <span className={statusStyles.warn.ink}>
                  {t('Affected models: {{total}}', {
                    total: formatNumber(alerts, locale),
                  })}
                </span>
              )}
            </CollapsibleTrigger>
          ) : (
            <span className='text-muted-foreground'>
              {t('No models available')}
            </span>
          )}
          <span className='text-muted-foreground inline-flex items-center gap-1 text-[10px] @md:text-[11px]'>
            <Timer className='hidden size-3.5 @md:block' aria-hidden='true' />
            {props.showSamples && group.sample_count !== undefined
              ? t('Samples: {{samples}}', {
                  samples: formatNumber(group.sample_count, locale),
                })
              : t('Updated at {{time}}', { time: props.updated })}
          </span>
        </div>
        <CollapsibleContent className='mt-1 border-t py-1.5'>
          <ModelMetrics group={group} showSamples={props.showSamples} />
        </CollapsibleContent>
      </Collapsible>
    </Card>
  )
}
