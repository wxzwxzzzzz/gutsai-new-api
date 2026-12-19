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
import type { ColumnDef } from '@tanstack/react-table'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { TruncatedCell } from '@/components/data-table'
import { GroupBadge } from '@/components/group-badge'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'

import type { UsageLog } from '../../data/schema'
import { getReasoningEffortVariant, parseLogOther } from '../../lib/format'
import {
  getGroupRatio,
  logBillingMode,
  logEndpoint,
  logMetadataText,
  logRequestQueue,
} from '../../lib/usage-metadata'
import { isDisplayableLogType, isTimingLogType } from '../../lib/utils'
import type { LogOtherData } from '../../types'
import { useUsageLogsContext } from '../usage-logs-provider'

/** Add columns beside their native equivalents without replacing the upstream renderers. */
export function enhanceLogColumns(
  base: ColumnDef<UsageLog>[],
  isAdmin: boolean,
  t: TFunction,
  viewerId?: number
) {
  const columns: ColumnDef<UsageLog>[] = []
  // Reduce the default 150px budget for short metrics. Long values can still
  // expand the table inside its scroll container instead of wrapping numbers.
  const compactWidths: Record<string, number> = {
    created_at: 150,
    channel: 98,
    model_name: 130,
    prompt_tokens: 104,
    quota: 96,
    use_time: 100,
    content: 122,
  }
  function textColumn(
    id: string,
    header: string,
    size: number,
    accessorFn: (log: UsageLog) => string | number | undefined,
    copy = false
  ): ColumnDef<UsageLog> {
    return {
      id,
      header,
      size,
      accessorFn,
      cell: function Metadata({ getValue }) {
        const { t, i18n } = useTranslation()
        const { sensitiveVisible } = useUsageLogsContext()
        const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
        const value = logMetadataText(id, getValue(), t, locale)
        if (!value) return '—'
        if (!sensitiveVisible) return '••••'
        if (copy) {
          return (
            <CopyButton
              size='sm'
              className='max-w-40 px-0 font-mono font-normal'
              value={value}
              tooltip={value}
              aria-label={`${header}: ${value}`}
            >
              <span className='truncate'>{value}</span>
            </CopyButton>
          )
        }
        return (
          <TruncatedCell className='max-w-44' tabIndex={0}>
            {value}
          </TruncatedCell>
        )
      },
    }
  }

  // Share one decode of each immutable log snapshot across the added fields.
  const metadata = new WeakMap<UsageLog, LogOtherData | null>()
  function other(log: UsageLog) {
    if (!metadata.has(log)) metadata.set(log, parseLogOther(log.other))
    return metadata.get(log) ?? null
  }

  function queue(log: UsageLog) {
    return logRequestQueue(log, other(log), isAdmin, viewerId)
  }

  for (const original of base) {
    const id =
      original.id ?? ('accessorKey' in original ? original.accessorKey : '')
    const size = compactWidths[id]
    const column = size ? { ...original, size } : original
    switch (id) {
      case 'user':
        if (!isAdmin) break
        columns.push(
          {
            id: 'user',
            header: t('User'),
            size: 148,
            accessorFn: (log) =>
              [
                log.user_deleted ? t('Deleted') : log.user_email,
                log.user_id > 0 ? `#${log.user_id}` : '',
              ]
                .filter(Boolean)
                .join(' '),
            cell: function Identity({ row, getValue }) {
              const {
                sensitiveVisible,
                setSelectedUserId,
                setUserInfoDialogOpen,
              } = useUsageLogsContext()
              if (!sensitiveVisible) return '••••'
              const log = row.original
              if (!log.user_id) return '—'
              if (log.user_deleted) {
                return (
                  <span className='text-muted-foreground'>
                    {getValue<string>()}
                  </span>
                )
              }
              return (
                <Button
                  variant='link'
                  className='text-foreground h-auto max-w-36 flex-col items-start gap-0 px-0 text-left font-normal'
                  aria-haspopup='dialog'
                  title={log.user_email}
                  onClick={() => {
                    setSelectedUserId(log.user_id)
                    setUserInfoDialogOpen(true)
                  }}
                >
                  {log.user_email && (
                    <span className='max-w-full truncate'>
                      {log.user_email}
                    </span>
                  )}
                  <span className='text-muted-foreground tabular-nums'>
                    #{log.user_id}
                  </span>
                </Button>
              )
            },
          },
          { ...column, id: 'username', header: t('Username'), size: 100 }
        )
        break
      case 'token_name':
        columns.push({ ...column, header: t('API Key'), size: 110 })
        break
      case 'model_name':
        columns.push(
          column,
          {
            id: 'reasoning_effort',
            header: t('Reasoning Effort'),
            size: 78,
            accessorFn: (log) => {
              const value = other(log)?.reasoning_effort
              return typeof value === 'string' ? value.trim() : ''
            },
            cell: ({ getValue }) => {
              const effort = getValue<string>()
              return effort ? (
                <StatusBadge
                  label={effort}
                  className='max-w-28'
                  variant={getReasoningEffortVariant(effort)}
                  copyable={false}
                />
              ) : (
                '—'
              )
            },
          },
          textColumn('request_path', t('Endpoint'), 126, (log) =>
            logEndpoint(other(log)?.request_path)
          ),
          textColumn('ip', t('IP'), 130, (log) =>
            isTimingLogType(log.type) ? log.ip : ''
          ),
          {
            id: 'group',
            header: t('Group'),
            size: 110,
            accessorFn: (log) =>
              isDisplayableLogType(log.type)
                ? log.group || other(log)?.group
                : '',
            cell: function Group({ getValue, row }) {
              const { sensitiveVisible } = useUsageLogsContext()
              const group = getValue<string>()
              if (!group || typeof group !== 'string') return '—'
              if (!sensitiveVisible) return '••••'
              return (
                <GroupBadge
                  group={group}
                  type='text'
                  ratio={getGroupRatio(other(row.original))}
                  containerClassName='max-w-44'
                />
              )
            },
          }
        )
        break
      case 'is_stream':
        columns.push(
          { ...column, header: t('Request type'), size: 72 },
          {
            id: 'billing_mode',
            header: t('Billing Mode'),
            size: 76,
            accessorFn: (log) => logBillingMode(log, other(log), t),
            cell: ({ getValue }) => getValue<string>() || '—',
          }
        )
        break
      case 'use_time':
        columns.push(column)
        if (isAdmin) {
          columns.push(
            textColumn(
              'request_size',
              t('Request size'),
              96,
              (log) => queue(log)?.body_bytes
            ),
            textColumn(
              'request_class',
              t('Request class'),
              98,
              (log) => queue(log)?.class
            )
          )
        }
        columns.push(
          textColumn('queue_wait_ms', t('Queue wait'), 110, (log) => {
            const record = queue(log)
            return record?.mode === 'observe' ? 'observe' : record?.wait_ms
          })
        )
        break
      case 'content':
        columns.push(
          textColumn(
            'request_id',
            t('Request ID'),
            168,
            (log) => log.request_id,
            true
          )
        )
        if (isAdmin) {
          columns.push(
            textColumn(
              'upstream_request_id',
              t('Upstream Request ID'),
              168,
              (log) => log.upstream_request_id,
              true
            )
          )
        }
        columns.push(
          textColumn(
            'user_agent',
            t('User Agent'),
            160,
            (log) => other(log)?.user_agent
          ),
          column
        )
        break
      default:
        columns.push(column)
    }
  }
  return columns
}
