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

import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import type { UsageLog } from '../../data/schema'
import {
  logRequestQueue,
  queueWaitLabel,
  requestClassLabel,
} from '../../lib/usage-metadata'
import type { LogOtherData } from '../../types'
import { useLogSensitiveVisible } from '../usage-logs-provider'
import { DetailRow } from './log-detail-layout'

export function RequestQueueDetails(props: {
  log: UsageLog
  other: LogOtherData
  isAdmin: boolean
}) {
  const { t, i18n } = useTranslation()
  const sensitiveVisible = useLogSensitiveVisible()
  const viewerId = useAuthStore((state) => state.auth.user?.id)
  if (!sensitiveVisible) return null
  const queue = logRequestQueue(props.log, props.other, props.isAdmin, viewerId)
  if (!queue) return null

  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const admissionClass = requestClassLabel(queue.class, t)
  return (
    <>
      {queue.mode && (
        <DetailRow
          label={t('Queue mode')}
          value={queue.mode === 'observe' ? t('Observe only') : t('Enforced')}
        />
      )}
      {queue.wait_ms != null && (
        <DetailRow
          label={t('Queue wait')}
          value={queueWaitLabel(queue.wait_ms, t, locale)}
        />
      )}
      {admissionClass && (
        <DetailRow
          label={t('Admission class')}
          value={
            <>
              {admissionClass}
              {queue.class === 'unknown' && (
                <span className='text-muted-foreground block break-normal'>
                  {t(
                    'Compressed requests and requests with unknown length are treated as large at admission.'
                  )}
                </span>
              )}
            </>
          }
        />
      )}
      {queue.body_bytes != null && (
        <DetailRow
          label={t('Size after decompression')}
          value={`${formatNumber(queue.body_bytes, locale)} B`}
        />
      )}
      {queue.declared_bytes != null && (
        <DetailRow
          label={t('Declared size')}
          value={`${formatNumber(queue.declared_bytes, locale)} B`}
        />
      )}
    </>
  )
}
