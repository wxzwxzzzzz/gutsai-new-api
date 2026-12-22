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
import { expect, it } from 'vitest'

import { topupBonusSchema } from '../lib/topup-bonus'

const tier = { amount: 200, value: 5 }
const tiers = Array.from({ length: 50 }, (_, index) => ({
  amount: index + 1,
  value: 0.01,
}))

it.each([
  { mode: 'off', rules: [] },
  { mode: 'off', rules: [{ amount: 1, value: 100 }] },
  { mode: 'off', rules: [{ amount: 200, value: 200 }] },
  { mode: 'fixed', rules: tiers },
  { mode: 'fixed', rules: [{ amount: 1000000, value: 1000000 }] },
  {
    mode: 'percent',
    rules: [
      { amount: 0.01, value: 100 },
      { amount: 1.15, value: 0.29 },
    ],
  },
])('accepts valid $mode tiers at supported boundaries', (draft) => {
  expect(topupBonusSchema.safeParse(JSON.stringify(draft)).success).toBe(true)
})

it.each([
  { mode: 'unknown', rules: [tier] },
  { mode: 'fixed', rules: [] },
  { mode: 'fixed', rules: [tier, tier] },
  { mode: 'percent', rules: [...tiers, tier] },
  {
    mode: 'off',
    rules: [
      { amount: 200, value: 200 },
      { amount: 1, value: 5 },
    ],
  },
  { mode: 'off', rules: [{ amount: 2, value: 0 }] },
  { mode: 'fixed', rules: [{ amount: 2, value: 2.01 }] },
  { mode: 'fixed', rules: [{ amount: 1000000.01, value: 1 }] },
  { mode: 'percent', rules: [{ amount: 2, value: 100.01 }] },
  { mode: 'percent', rules: [{ amount: 2, value: -1 }] },
  { mode: 'fixed', rules: [{ amount: 1.001, value: 1 }] },
  { mode: 'fixed', rules: [{ amount: 2, value: 1.001 }] },
  { mode: 'fixed', rules: [{ amount: 2, value: '1' }] },
  { mode: 'percent', rules: [{ amount: null, value: 5 }] },
  { mode: 'percent', rules: [{ amount: 10, value: 1, extra: true }] },
  { mode: 'percent', rules: [tier], extra: true },
  { mode: 'off', rules: null },
])('rejects invalid bonus configuration %# ($mode)', (draft) => {
  expect(topupBonusSchema.safeParse(JSON.stringify(draft)).success).toBe(false)
})
