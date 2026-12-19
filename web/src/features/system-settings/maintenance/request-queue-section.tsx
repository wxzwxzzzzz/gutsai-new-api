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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import {
  getServerErrorMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'

import {
  SettingsControlGroup,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsSection } from '../components/settings-section'
import {
  queueModeLabels,
  requestQueueSnapshot,
  type RequestQueueSnapshot,
} from './lib/request-queue'
import { RequestQueueForm } from './request-queue-form'

const queueKey = ['performance', 'request-queue'] as const

export function RequestQueueSection() {
  const { t } = useTranslation()
  const id = useId()
  const client = useQueryClient()
  const [autoRefresh, setAutoRefresh] = useState(false)
  const query = useQuery({
    queryKey: queueKey,
    queryFn: async ({ signal }) => {
      const res = await api.get<{
        success: boolean
        data?: { request_queue?: unknown }
      }>('/api/performance/stats', { signal, disableDuplicate: true })
      const result = requestQueueSnapshot.safeParse(
        requireServerSuccess(res.data).data?.request_queue
      )
      if (!result.success) throw new Error(t('Invalid response'))
      return result.data
    },
    refetchInterval: autoRefresh ? 5000 : false,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
    meta: { errorToast: false },
  })

  if (query.isPending) return <LoadingState />
  if (!query.data) {
    return (
      <ErrorState
        title={t('Failed to load settings')}
        description={getServerErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    )
  }

  const { config, stats } = query.data
  return (
    <SettingsSection title={t('Request queue')}>
      <SettingsControlGroup role='group' aria-label={t('Current load')}>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex min-w-0 flex-wrap items-center gap-2'>
            <h4 className='text-sm font-medium'>{t('Current load')}</h4>
            <StatusBadge
              copyable={false}
              variant={config.mode === 'enforce' ? 'success' : 'neutral'}
            >
              {queueModeLabels(t)[config.mode]}
            </StatusBadge>
          </div>
          <div className='flex flex-wrap items-center gap-3'>
            <SettingsSwitchField
              controlId={id}
              label={t('Auto refresh (5s)')}
              checked={autoRefresh}
              onCheckedChange={setAutoRefresh}
              className='gap-2 py-0'
            />
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t('Refresh')}
            </Button>
          </div>
        </div>
        {query.isRefetchError && (
          <Alert variant='destructive'>
            <AlertDescription>
              {t('Refresh failed. Showing the last successful snapshot.')}
            </AlertDescription>
          </Alert>
        )}
        <QueueStats config={config} stats={stats} />
      </SettingsControlGroup>
      <RequestQueueForm
        config={config}
        onSaved={(saved) => {
          client.setQueryData<RequestQueueSnapshot>(
            queueKey,
            (previous) => previous && { ...previous, config: saved }
          )
          void query.refetch()
        }}
      />
    </SettingsSection>
  )
}

function QueueStats(props: RequestQueueSnapshot) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const stats = props.stats
  const enforcing = props.config.mode === 'enforce'
  const memory = (mib?: number) =>
    mib === undefined || mib < 0 ? '—' : `${formatNumber(mib, locale)} MiB`
  const limit = (value?: number) =>
    enforcing && value !== undefined ? formatNumber(value, locale) : '—'
  const legacyMemory =
    stats.available_mib < 0 ? t('Unknown') : memory(stats.available_mib)
  const current = [
    [t('Running requests'), formatNumber(stats.active, locale)],
    [t('Waiting requests'), formatNumber(stats.waiting, locale)],
    [t('Waiting users'), formatNumber(stats.waiting_users, locale)],
    [t('Effective concurrency (large/unknown)'), limit(stats.effective_limit)],
    stats.host_available_mib === undefined
      ? [t('Available memory'), legacyMemory]
      : [t('Total limit'), limit(stats.effective_total)],
    [
      t('Mean queue time'),
      t('{{value}} ms', { value: formatNumber(stats.average_wait_ms, locale) }),
    ],
  ]
  const rows = [
    stats.host_available_mib !== undefined &&
      ([
        t('Memory protection'),
        [
          [t('Host available memory'), memory(stats.host_available_mib)],
          [
            t('New API container headroom'),
            memory(stats.container_available_mib),
          ],
          [
            t('Medium and larger (including unknown)'),
            limit(stats.effective_heavy),
          ],
          [
            t('Shared body budget'),
            enforcing ? memory(stats.body_budget_mib) : '—',
          ],
        ],
      ] as const),
    [
      t('Running by size'),
      [
        [t('Normal'), stats.normal],
        [t('Medium'), stats.medium],
        [t('Large'), stats.large],
        [t('Unknown'), stats.unknown],
        [
          t('Most active user'),
          stats.top_user_id > 0
            ? t('#{{id}} ({{active}} active)', {
                id: stats.top_user_id,
                active: formatNumber(stats.top_active, locale),
              })
            : '—',
        ],
      ],
    ],
    [
      t('Totals'),
      [
        [t('Admitted'), stats.admitted],
        [t('Rejected'), stats.rejected],
        [t('Cancelled'), stats.cancelled],
        [t('Timed out'), stats.timed_out],
      ],
    ],
  ] as const

  return (
    <div className='grid min-w-0 gap-3 tabular-nums'>
      <dl className='grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6'>
        {current.map(([label, value]) => (
          <div
            key={label}
            className='flex min-w-0 flex-col justify-between gap-0.5'
          >
            <dt className='text-muted-foreground text-xs'>{label}</dt>
            <dd aria-label={label} className='font-medium wrap-anywhere'>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {rows.map((row) => {
        if (!row) return null
        const [title, entries] = row
        return (
          <div
            key={title}
            className='flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs xl:grid xl:grid-cols-6 xl:gap-x-3'
          >
            <h5 className='font-medium'>{title}</h5>
            <dl
              aria-label={title}
              className='flex flex-wrap gap-x-4 gap-y-1 xl:col-span-5 xl:grid xl:grid-cols-subgrid'
            >
              {entries.map(([label, value]) => (
                <div
                  key={label}
                  className='flex min-w-0 flex-wrap gap-x-1.5 wrap-anywhere'
                >
                  <dt className='text-muted-foreground'>{label}</dt>
                  <dd aria-label={label} className='font-medium wrap-anywhere'>
                    {typeof value === 'number'
                      ? formatNumber(value, locale)
                      : value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )
      })}
    </div>
  )
}
