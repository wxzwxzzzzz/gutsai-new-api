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
import * as z from 'zod'

import { tryJsonParse } from '../../utils/json-parser'

export const DEFAULT_TOPUP_BONUS = '{"mode":"off","rules":[]}'
export const MAX_BONUS_RULES = 50

// Empty visual inputs are null only while editing. A draft with gaps cannot be saved.
const bonusDraft = z.strictObject({
  mode: z.enum(['off', 'fixed', 'percent']),
  rules: z.array(
    z.strictObject({
      amount: z.number().nullable(),
      value: z.number().nullable(),
    })
  ),
})

export function parseBonusDraft(value: string) {
  const parsed = tryJsonParse(value)
  if (!parsed.success) return null
  return bonusDraft.safeParse(parsed.data).data ?? null
}

function validAmount(value: number | null): value is number {
  return value !== null && value > 0 && Number(value.toFixed(2)) === value
}

export function bonusRuleError(
  draft: z.infer<typeof bonusDraft>,
  index: number
): string | null {
  const { mode, rules } = draft
  const { amount, value } = rules[index]
  if (!validAmount(amount) || !validAmount(value)) {
    return 'Enter positive numbers with up to two decimal places.'
  }
  if (amount > 1000000) {
    return 'The payment threshold cannot exceed CNY 1,000,000.'
  }
  if (
    rules.some((rule, position) => position !== index && rule.amount === amount)
  ) {
    return 'Each payment threshold must be unique.'
  }
  if (mode === 'fixed' && value > amount) {
    return 'The bonus cannot exceed the payment threshold.'
  }
  if (mode === 'percent' && value > 100) {
    return 'The bonus rate cannot exceed 100%.'
  }
  return null
}

export const topupBonusSchema = z.string().superRefine((value, ctx) => {
  const draft = parseBonusDraft(value)
  if (!draft) {
    ctx.addIssue({
      code: 'custom',
      message: 'Invalid top-up bonus configuration',
    })
    return
  }
  if (draft.rules.length > MAX_BONUS_RULES) {
    ctx.addIssue({ code: 'custom', message: 'Use up to 50 bonus tiers.' })
    return
  }
  if (draft.mode !== 'off' && draft.rules.length === 0) {
    ctx.addIssue({
      code: 'custom',
      message: 'Add a tier before enabling the bonus.',
    })
    return
  }
  for (const index of draft.rules.keys()) {
    const error = bonusRuleError(draft, index)
    if (error) {
      ctx.addIssue({ code: 'custom', message: error })
      return
    }
  }
  if (draft.mode === 'off') {
    const canFix = draft.rules.every(
      (rule) => Number(rule.value) <= Number(rule.amount)
    )
    const canPercent = draft.rules.every((rule) => Number(rule.value) <= 100)
    if (!canFix && !canPercent) {
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid top-up bonus configuration',
      })
    }
  }
})
