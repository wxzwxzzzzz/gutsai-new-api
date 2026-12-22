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

import { createQueueFormSchema, requestQueueSnapshot } from '../request-queue'

const draft = {
  mode: 'enforce',
  medium_mib: 1,
  large_mib: 1024,
  max_concurrent: 32,
  per_user: 32,
  max_waiting: 200,
  wait_seconds: 120,
  memory_guard: true,
}

describe('request queue validation', () => {
  it('accepts inclusive limits for the entire system, including a per-user default equal to the global limit', () => {
    const schema = createQueueFormSchema(i18next.t)
    expect(schema.parse(draft)).toEqual(draft)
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

  it.each([33, 512, 1024])(
    'accepts global concurrency %s without increasing the default per-user ceiling',
    (max_concurrent) => {
      const schema = createQueueFormSchema(i18next.t)
      const config = { ...draft, max_concurrent }
      expect(schema.parse(config)).toEqual(config)
      expect(
        schema.safeParse({ ...config, per_user: 33 }).error?.issues
      ).toContainEqual(expect.objectContaining({ path: ['per_user'] }))
    }
  )

  it.each(['off', 'observe', 'enforce'])(
    'ignores legacy routing filters when reading and saving %s',
    (mode) => {
      const config = { ...draft, mode }
      const legacy = { ...config, groups: ['auto', '*'], channel_ids: null }
      expect(requestQueueSnapshot.shape.config.parse(legacy)).toEqual(config)
      expect(createQueueFormSchema(i18next.t).parse(legacy)).toEqual(config)
    }
  )

  it.each([
    ['mode', 'invalid'],
    ['medium_mib', 0],
    ['medium_mib', 1.5],
    ['large_mib', 1025],
    ['large_mib', 1],
    ['max_concurrent', 0],
    ['max_concurrent', 1025],
    ['max_concurrent', 1.5],
    ['per_user', 0],
    ['per_user', 33],
    ['per_user', 1.5],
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
