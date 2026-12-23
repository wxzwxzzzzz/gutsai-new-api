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
import { useQuery } from '@tanstack/react-query'
import { ClockAlert, HeartPulse, Info, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { Main } from '@/components/layout/components/main'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsAdmin } from '@/hooks/use-admin'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import {
  getServerErrorMessage,
  getServerErrorStatus,
} from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { getGroupMonitor } from './api'
import { GroupCard } from './components/GroupCard'
import { formatMonitorWindow, hasIssue, statusStyles } from './lib/presentation'

export function GroupMonitor() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const admin = useIsAdmin()
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [expanded, setExpanded] = useState<string[]>([])
  const query = useQuery({
    queryKey: ['group-monitor', user?.id, user?.role, user?.group],
    enabled: !!user,
    queryFn: async ({ signal }) => {
      try {
        return await getGroupMonitor(signal)
      } catch (error) {
        if (signal.aborted) throw error
        const status = getServerErrorStatus(error)
        // A revoked grant must also clear the previous value from the query cache.
        if (status === 401 || status === 403) return null
        // Keep a failed refresh on this page instead of the app-wide /500 redirect.
        if (status === 500) {
          throw new Error(getServerErrorMessage(error))
        }
        throw error
      }
    },
    staleTime: 0,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })

  const data = query.data
  const snapshot = data?.status === 'active' ? data.snapshot : undefined
  const start = snapshot?.window_start
  const clock = useMemo(
    () => (start ? formatMonitorWindow(start, locale) : null),
    [start, locale]
  )
  const updated =
    clock && snapshot ? clock.updateTime.format(snapshot.updated_at * 1000) : ''
  const groups = snapshot?.groups ?? []
  const issues = groups.filter(
    (group) => hasIssue(group) || group.models.some(hasIssue)
  )
  const visible = issuesOnly ? issues : groups
  const stale = query.isError || query.isPaused
  const refresh = () => void query.refetch({ cancelRefetch: false })

  if (!user) return null

  let content
  if (query.isLoading) {
    content = <LoadingState />
  } else if (!data) {
    content = (
      <ErrorState title={t('Could not load group metrics')} onRetry={refresh} />
    )
  } else if (data.status === 'disabled') {
    content = <EmptyState title={t('Group monitoring is disabled')} />
  } else if (data.status === 'paused') {
    content = <EmptyState title={t('Performance data collection is paused')} />
  } else if (!groups.length) {
    content = <EmptyState title={t('No groups are available for monitoring')} />
  } else if (!visible.length) {
    content = (
      <EmptyState
        icon={HeartPulse}
        title={t('No groups or models match this filter')}
      />
    )
  } else if (clock) {
    content = (
      <section
        aria-label={t('Monitored groups')}
        className='grid grid-cols-1 items-start gap-3 @min-[44rem]/content:grid-cols-2 @min-[62rem]/content:gap-4'
      >
        {visible.map((group) => (
          <GroupCard
            key={group.group}
            group={group}
            times={clock.times}
            updated={updated}
            stale={stale}
            showSamples={admin}
            expanded={expanded.includes(group.group)}
            onExpandedChange={(open) =>
              setExpanded((current) =>
                open
                  ? [...current, group.group]
                  : current.filter((name) => name !== group.group)
              )
            }
          />
        ))}
      </section>
    )
  }

  return (
    <Main>
      <div className='min-h-0 flex-1 overflow-y-auto px-3 py-5 tabular-nums sm:px-5 sm:py-6 xl:px-8'>
        <header className='mb-3.5 flex flex-wrap items-center justify-between gap-2 sm:mb-5'>
          <h1 className='flex flex-wrap items-center gap-2 text-lg font-bold sm:text-xl'>
            {t('Group monitor')}
            {admin && <Badge variant='outline'>{t('Admin')}</Badge>}
          </h1>
          <div className='flex max-w-full items-center gap-1.5'>
            {groups.length > 0 && (
              <ToggleGroup
                aria-label={t('Filter monitored groups')}
                size='sm'
                spacing={1}
                className='min-w-0 rounded-xl border p-0.5'
                value={[issuesOnly ? 'issues' : 'all']}
                onValueChange={(value) => {
                  if (value.length) setIssuesOnly(value[0] === 'issues')
                }}
              >
                <ToggleGroupItem
                  value='all'
                  className='h-auto min-h-7 shrink px-1.5 text-xs whitespace-normal aria-pressed:font-semibold sm:px-3 sm:text-[13px]'
                >
                  {t('All groups')} {formatNumber(groups.length, locale)}
                </ToggleGroupItem>
                <ToggleGroupItem
                  value='issues'
                  className='h-auto min-h-7 shrink px-1.5 text-xs whitespace-normal aria-pressed:font-semibold sm:px-3 sm:text-[13px]'
                >
                  {t('Issues only')} {formatNumber(issues.length, locale)}
                </ToggleGroupItem>
              </ToggleGroup>
            )}
            <Button
              type='button'
              variant='outline'
              size='icon'
              className='rounded-full'
              aria-label={t('Refresh')}
              aria-busy={query.isFetching}
              disabled={query.isFetching}
              focusableWhenDisabled
              onClick={refresh}
            >
              <RefreshCw
                aria-hidden='true'
                className={cn(query.isFetching && 'motion-safe:animate-spin')}
              />
            </Button>
          </div>
        </header>
        {data && stale && (
          <Alert className='mb-3'>
            <ClockAlert aria-hidden='true' />
            <AlertTitle>
              {t('Refresh failed. The last snapshot is out of date.')}
            </AlertTitle>
          </Alert>
        )}
        {clock && (
          <div className='mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:mb-4 sm:text-xs'>
            <div className='text-muted-foreground flex flex-wrap items-baseline gap-x-2.5 gap-y-1'>
              <h2 className='text-foreground text-sm font-semibold sm:text-[15px]'>
                {t('Live traffic')}
              </h2>
              <span>
                {clock.range} · {t('Beijing time')}
              </span>
              {(admin || stale || !visible.length) && (
                <span>{t('Updated at {{time}}', { time: updated })}</span>
              )}
            </div>
            <MonitorLegend />
          </div>
        )}
        {content}
        {groups.length > 0 && (
          <p className='text-muted-foreground mt-5 flex items-start gap-2 text-xs leading-relaxed'>
            <Info className='mt-0.5 size-4 shrink-0' aria-hidden='true' />
            <span>
              {t(
                'Site-wide metrics for the groups and models you can access. Each bar is one minute. Tap a bar or use the arrow keys for details.'
              )}
              {groups.every((group) => group.state === 'empty') && (
                <>
                  {' '}
                  {t(
                    'No traffic recorded in this window. After a restart, data appears as new minutes are collected.'
                  )}
                </>
              )}
            </span>
          </p>
        )}
      </div>
    </Main>
  )
}

function MonitorLegend() {
  const { t } = useTranslation()
  const entries = [
    { style: statusStyles.good, label: t('Healthy') },
    { style: statusStyles.warn, label: t('Fluctuating') },
    { style: statusStyles.bad, label: t('Disrupted') },
    { style: statusStyles.empty, label: t('No data / few samples') },
  ]
  return (
    <div className='text-muted-foreground flex flex-wrap gap-x-2.5 gap-y-1 sm:gap-x-4'>
      {entries.map((entry) => (
        <span key={entry.label} className='inline-flex items-center gap-1'>
          <span
            aria-hidden='true'
            className={cn('size-2 rounded-xs', entry.style.bar)}
          />
          {entry.label}
        </span>
      ))}
    </div>
  )
}
