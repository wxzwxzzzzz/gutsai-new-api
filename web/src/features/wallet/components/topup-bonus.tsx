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
import { Gift } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { getCurrencyDisplay } from '@/lib/currency'
import { formatNumber, formatQuota } from '@/lib/format'

import type {
  PaymentQuote,
  TopupBonus,
  TopupCredits,
  TopupStatus,
} from '../types'

export function TopupCreditSummary(props: {
  credits: TopupCredits
  status: TopupStatus
}) {
  const { t } = useTranslation()
  const base = props.credits.base_quota
  const bonus = props.credits.bonus_quota
  if (
    !base ||
    !bonus ||
    base < 0 ||
    bonus < 0 ||
    !Number.isSafeInteger(base) ||
    !Number.isSafeInteger(bonus) ||
    !Number.isSafeInteger(base + bonus)
  ) {
    return null
  }

  if (props.status !== 'pending' && props.status !== 'success') {
    return (
      <p className='text-muted-foreground mt-2 text-xs'>
        {t('Bonus not credited')}
      </p>
    )
  }

  return (
    <dl className='bg-muted/50 mt-3 grid grid-cols-2 gap-2 rounded-lg p-3 text-sm wrap-anywhere tabular-nums sm:grid-cols-3'>
      <div>
        <dt className='text-muted-foreground text-xs'>{t('Base credit')}</dt>
        <dd className='font-medium'>{formatQuota(base)}</dd>
      </div>
      <div>
        <dt className='text-muted-foreground text-xs'>{t('Top-up bonus')}</dt>
        <dd className='font-medium text-emerald-700 dark:text-emerald-400'>
          +{formatQuota(bonus)}
        </dd>
      </div>
      <div className='col-span-2 sm:col-span-1'>
        <dt className='text-muted-foreground text-xs'>
          {props.status === 'success'
            ? t('Total credited')
            : t('Estimated credit')}
        </dt>
        <dd className='font-semibold'>{formatQuota(base + bonus)}</dd>
      </div>
    </dl>
  )
}

export function TopupBonusPreview(props: { quote?: PaymentQuote | null }) {
  const { t } = useTranslation()
  const quote = props.quote
  if (!quote?.epay || getCurrencyDisplay().config.quotaDisplayType !== 'CNY') {
    return null
  }

  if (quote.bonus_ineligible_reason === 'discount') {
    return (
      <p role='status' className='text-muted-foreground text-sm'>
        {t('The discount takes priority. No top-up bonus applies.')}
      </p>
    )
  }
  if (!quote.bonus_quota) return null
  return (
    <div aria-live='polite'>
      <TopupCreditSummary credits={quote} status='pending' />
    </div>
  )
}

export function TopupBonusRules(props: { bonus?: TopupBonus }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const bonus = props.bonus
  if (
    !bonus ||
    (bonus.mode !== 'fixed' && bonus.mode !== 'percent') ||
    !Array.isArray(bonus.rules) ||
    !bonus.rules.length ||
    getCurrencyDisplay().config.quotaDisplayType !== 'CNY'
  ) {
    return null
  }

  return (
    <div className='space-y-2 rounded-lg border p-3 text-sm'>
      <div className='flex items-center gap-2 font-medium'>
        <Gift
          aria-hidden='true'
          className='size-4 text-emerald-700 dark:text-emerald-400'
        />
        {t('Epay bonus tiers')}
      </div>
      <ul className='flex max-h-40 flex-wrap gap-2 overflow-y-auto'>
        {[...bonus.rules]
          .sort((a, b) => a.amount - b.amount)
          .map((rule) => (
            <li
              key={rule.amount}
              className='bg-muted rounded-md px-2 py-1 tabular-nums'
            >
              {bonus.mode === 'percent' && '≥ '}¥
              {formatNumber(rule.amount, locale)} →{' '}
              <span className='font-medium text-emerald-700 dark:text-emerald-400'>
                +
                {bonus.mode === 'percent'
                  ? `${formatNumber(rule.value, locale)}%`
                  : `¥${formatNumber(rule.value, locale)}`}
              </span>
            </li>
          ))}
      </ul>
      <p className='text-muted-foreground text-xs'>
        {bonus.mode === 'fixed'
          ? t('The amount paid must match the tier exactly.')
          : t(
              'Only the rate at the highest amount reached applies. The bonus rounds down to the nearest cent.'
            )}{' '}
        {t('Discounts and bonuses do not stack.')}
      </p>
    </div>
  )
}
