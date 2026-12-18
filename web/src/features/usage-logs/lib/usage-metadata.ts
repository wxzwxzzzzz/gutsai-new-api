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

import { LOG_TYPE_ENUM } from '../constants'
import type { UsageLog } from '../data/schema'
import type { LogOtherData } from '../types'
import { isViolationFeeLog } from './format'
import { isPerCallBilling } from './utils'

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
