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
import { useTranslation } from 'react-i18next'

import {
  StaticDataTable,
  staticDataTableClassNames,
} from '@/components/data-table'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { MonitorGroup } from '../api'
import { formatMetrics, stateLabel, statusStyles } from '../lib/presentation'

type ModelMetricsProps = {
  group: MonitorGroup
  showSamples: boolean
}

export function ModelMetrics(props: ModelMetricsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const rows = props.group.models.map((model) => ({
    ...model,
    ...formatMetrics(model),
  }))

  return (
    <StaticDataTable
      className={staticDataTableClassNames.embeddedContainer}
      tableProps={{
        'aria-label': t('Model metrics for {{group}}', {
          group: props.group.group,
        }),
      }}
      tableClassName='[&_tbody>tr]:h-auto [&_td]:px-0.5 [&_td]:py-2 [&_td]:text-right [&_td]:text-[10px] [&_td]:font-normal @xs:[&_td]:text-[11px] @md:[&_td]:text-xs [&_th]:h-8 [&_th]:px-0.5 [&_th]:text-right [&_th]:text-[10px] [&_th]:font-normal [&_th]:whitespace-normal [&_th]:text-muted-foreground @md:[&_th]:text-[11px] [&_tr>:first-child]:pl-0 [&_tr>:first-child]:text-left [&_tr>:last-child]:pr-0'
      data={rows}
      getRowKey={(row) => row.model}
      columns={[
        {
          id: 'model',
          header: t('Model'),
          className: 'w-[31%] @md:w-[36%]',
          cellClassName: 'max-w-0 whitespace-normal',
          cell: (row) => (
            <div className='flex items-center gap-1 @md:gap-1.5'>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  statusStyles[row.state].bar
                )}
                role='img'
                aria-label={stateLabel(row.state, t)}
                title={stateLabel(row.state, t)}
              />
              <div className='min-w-0 wrap-anywhere'>
                {row.model}
                {(row.state === 'insufficient' || row.state === 'empty') && (
                  <span className='text-muted-foreground block'>
                    {stateLabel(row.state, t)}
                  </span>
                )}
                {props.showSamples && row.sample_count !== undefined && (
                  <span className='text-muted-foreground block'>
                    {t('Samples: {{samples}}', {
                      samples: formatNumber(row.sample_count, locale),
                    })}
                  </span>
                )}
              </div>
            </div>
          ),
        },
        {
          id: 'success',
          header: t('Success rate'),
          cellClassName: (row) =>
            cn('font-semibold!', statusStyles[row.state].ink),
          cell: (row) => row.rate,
        },
        { id: 'ttft', header: t('First response'), cell: (row) => row.ttft },
        { id: 'latency', header: t('Latency'), cell: (row) => row.latency },
        { id: 'tps', header: t('TPS'), cell: (row) => row.tps },
      ]}
    />
  )
}
