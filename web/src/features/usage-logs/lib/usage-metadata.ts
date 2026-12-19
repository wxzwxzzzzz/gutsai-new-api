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

import { formatBytes, formatNumber } from '@/lib/format'

import { LOG_TYPE_ENUM } from '../constants'
import type { UsageLog } from '../data/schema'
import type { LogOtherData, RequestQueueInfo } from '../types'
import { isViolationFeeLog } from './format'
import { isPerCallBilling, isTimingLogType } from './utils'

export function getGroupRatio(other: LogOtherData | null): number | null {
  const userGroupRatio = other?.user_group_ratio
  if (
    userGroupRatio != null &&
    userGroupRatio !== -1 &&
    Number.isFinite(userGroupRatio)
  ) {
    return userGroupRatio
  }

  const groupRatio = other?.group_ratio
  if (groupRatio != null && groupRatio !== 1 && Number.isFinite(groupRatio)) {
    return groupRatio
  }

  return null
}

/** Describe the recorded unit, never infer a charge from token counts or today's prices. */
export function logBillingMode(
  log: UsageLog,
  other: LogOtherData | null,
  t: TFunction
): string {
  if (log.type !== LOG_TYPE_ENUM.CONSUME || !other) return ''
  if (isViolationFeeLog(other)) return t('Violation Fee')
  if (other.billing_unit === 'request') return t('Per Request')
  if (other.billing_unit === 'token') return t('Token-based')
  if (other.billing_mode === 'tiered_expr') return t('Dynamic Pricing')
  if (other.billing_mode || other.billing_unit) return ''
  if (
    Number.isFinite(other.model_price) &&
    isPerCallBilling(other.model_price)
  ) {
    return t('Per Request')
  }
  if (Number.isFinite(other.model_ratio) && !other.is_task) {
    return t('Token-based')
  }
  return ''
}

export function logEndpoint(path: unknown): string {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//')
  ) {
    return ''
  }
  return path.split(/[?#]/, 1)[0]
}

function recordedCount(value: number | undefined): number | undefined {
  return value != null && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

/** The self endpoint only records a wait for enforced requests. Never fall
 * back to an admin measurement in a personal view, even for an admin user. */
export function logRequestQueue(
  log: UsageLog,
  other: LogOtherData | null,
  isAdmin: boolean,
  viewerId?: number
): Partial<RequestQueueInfo> | undefined {
  if (!isTimingLogType(log.type) || !other) return
  if (!isAdmin && viewerId != null && log.user_id !== viewerId) return

  const record = other.admin_info?.request_queue
  if (record && record.mode !== 'observe' && record.mode !== 'enforce') return

  const wait = recordedCount(other.queue_wait_ms)
  if (!isAdmin || !record) {
    if (record?.mode === 'observe' || wait == null) return
    return { wait_ms: wait }
  }
  return {
    mode: record.mode,
    class: record.class,
    body_bytes: recordedCount(record.body_bytes),
    declared_bytes: recordedCount(record.declared_bytes),
    wait_ms:
      record.mode === 'enforce'
        ? (recordedCount(record.wait_ms) ?? wait)
        : undefined,
  }
}

export function requestClassLabel(value: unknown, t: TFunction): string {
  switch (value) {
    case 'normal':
      return t('Normal')
    case 'medium':
      return t('Medium')
    case 'large':
      return t('Large')
    case 'unknown':
      return t('Unknown')
    default:
      return ''
  }
}

export function queueWaitLabel(
  ms: number,
  t: TFunction,
  locale?: string
): string {
  const duration = t('{{value}} ms', { value: formatNumber(ms, locale) })
  return ms === 0 ? `${t('No wait')} (${duration})` : duration
}

/** TanStack caches accessor results. Localize raw measurements at render time
 * so the desktop cell and the mobile inspection dialog follow language changes. */
export function logMetadataText(
  id: string,
  value: unknown,
  t: TFunction,
  locale?: string
): string {
  switch (id) {
    case 'request_size':
      return typeof value === 'number' ? formatBytes(value, locale) : ''
    case 'request_class':
      return requestClassLabel(value, t)
    case 'queue_wait_ms':
      if (value === 'observe') return t('Observe only')
      return typeof value === 'number' ? queueWaitLabel(value, t, locale) : ''
    default:
      return typeof value === 'string' ? value : ''
  }
}
