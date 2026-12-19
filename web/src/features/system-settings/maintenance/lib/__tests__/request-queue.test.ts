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
import i18next from 'i18next'
import { describe, expect, it } from 'vitest'

import { createQueueFormSchema, queueConfig } from '../request-queue'

const draft = {
  mode: 'enforce',
  groups: 'dedicated',
  channel_ids: '1',
  medium_mib: 1,
  large_mib: 1024,
  max_concurrent: 32,
  per_user: 32,
  max_waiting: 200,
  wait_seconds: 120,
  memory_guard: true,
}

const ids = Array.from({ length: 64 }, (_, index) => index + 1).join(',')

describe('request queue validation', () => {
  it('accepts both inclusive limit extremes and exactly 64 entries', () => {
    const schema = createQueueFormSchema(i18next.t)
    expect(
      schema.parse({ ...draft, groups: ids, channel_ids: ids })
    ).toMatchObject({ groups: ids, channel_ids: ids })
    const minimum = {
      ...draft,
      large_mib: 2,
      max_concurrent: 1,
      per_user: 1,
      max_waiting: 1,
      wait_seconds: 1,
    }
    expect(schema.parse(minimum)).toEqual(minimum)
  })

  it('allows empty lists only when off and serializes them as arrays', () => {
    const schema = createQueueFormSchema(i18next.t)
    const empty = { ...draft, mode: 'off', groups: ' ', channel_ids: '' }
    expect(queueConfig(schema.parse(empty))).toMatchObject({
      groups: [],
      channel_ids: [],
    })
    for (const mode of ['observe', 'enforce']) {
      const result = schema.safeParse({ ...empty, mode })
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([
        ['groups'],
        ['channel_ids'],
      ])
    }
  })

  it.each([
    ['groups', ' auto '],
    ['groups', 'VIP,Auto'],
    ['groups', '*'],
    ['groups', 'vip*'],
    ['groups', 'vip, ,team'],
    ['groups', 'vip, vip '],
    ['groups', `vip,${ids}`],
    ['groups', '组'.repeat(65)],
    ['groups', 'a\tb'],
    ['channel_ids', '1,01'],
    ['channel_ids', '2,'],
    ['channel_ids', '3,,4'],
    ['channel_ids', '0'],
    ['channel_ids', '-1'],
    ['channel_ids', '1.5'],
    ['channel_ids', '1e2'],
    ['channel_ids', '0x10'],
    ['channel_ids', '2147483648'],
    ['channel_ids', `${ids},65`],
    ['medium_mib', 0],
    ['medium_mib', 1.5],
    ['large_mib', 1025],
    ['large_mib', 1],
    ['max_concurrent', 0],
    ['max_concurrent', 33],
    ['per_user', 0],
    ['per_user', 33],
    ['max_waiting', 0],
    ['max_waiting', 201],
    ['wait_seconds', 0],
    ['wait_seconds', 121],
  ] as const)('rejects %s = %s on the affected field', (name, value) => {
    const result = createQueueFormSchema(i18next.t).safeParse({
      ...draft,
      [name]: value,
    })
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: [name] })
    )
  })
})
