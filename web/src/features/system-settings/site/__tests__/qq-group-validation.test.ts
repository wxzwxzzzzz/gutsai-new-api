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
import { describe, expect, it } from 'vitest'

import { parseQQGroupOption, qqGroupSchema } from '../lib/qq-group'

const empty = { enabled: false, name: '', number: '', link: '' }

describe('QQ group option', () => {
  it.each(['', '{', 'null', '{"enabled":"true","number":1234}'])(
    'defaults missing or malformed option %j to disabled without contact details',
    (option) => {
      expect(parseQQGroupOption(option)).toEqual(empty)
    }
  )

  it('requires contact details only when enabled', () => {
    expect(qqGroupSchema.parse(empty)).toEqual(empty)
    expect(
      qqGroupSchema.safeParse({ ...empty, enabled: true, name: 'Test' }).success
    ).toBe(false)
  })

  it('counts Unicode code points rather than UTF-16 units after trimming the label', () => {
    const name = '🧪'.repeat(20)
    expect(qqGroupSchema.parse({ ...empty, name: ` ${name} ` }).name).toBe(name)
    expect(
      qqGroupSchema.safeParse({ ...empty, name: `${name}X` }).success
    ).toBe(false)
  })

  it('rejects a valid invitation if the UTF-8 option exceeds the server limit', () => {
    const group = {
      ...empty,
      name: '测'.repeat(20),
      link: `https://qm.qq.com/q/${'A'.repeat(4000)}`,
    }
    expect(qqGroupSchema.safeParse(group).success).toBe(false)
    expect(parseQQGroupOption(JSON.stringify(group))).toEqual(empty)
  })

  it.each(['1000', '123456789012'])(
    'allows the boundary group number %s without a link',
    (number) => {
      const group = { ...empty, enabled: true, number }
      expect(qqGroupSchema.parse(group)).toEqual(group)
    }
  )

  it.each(['123', '1234567890123', '01234', '１234', '12 34', '1000\n'])(
    'rejects invalid group number %j even when disabled',
    (number) => {
      expect(qqGroupSchema.safeParse({ ...empty, number }).success).toBe(false)
    }
  )

  it.each([
    'https://qm.qq.com/q/Test_1-X',
    'https://qm.qq.com:443/q/Test_1-X/',
    'https://qm.qq.com/cgi-bin/qm/qr?k=Test_1-X',
  ])('accepts an invitation of the form %s without a number', (link) => {
    const group = { ...empty, enabled: true, link }
    expect(qqGroupSchema.parse(group)).toEqual(group)
  })

  it.each([
    'http://qm.qq.com/q/Test',
    'https://user:pass@qm.qq.com/q/Test',
    'https://qm.qq.com@other.invalid/q/Test',
    'https://qm.qq.com.other.invalid/q/Test',
    'https://qm.qq.com:8443/q/Test',
    'https://qm.qq.com./q/Test',
    'https://qm.qq.com/other/../q/Test',
    'https://qm.qq.com/q/',
    'https://qm.qq.com/q/Test#fragment',
    'https://qm.qq.com/q/Test?redirect=https://other.invalid',
    'https://qm.qq.com/q/Test%2Fmore',
    'https://qm.qq.com\\q\\Test',
    'https://qm.qq.com/q/Te\nst',
    'https://qm.qq.com/q/Test\r\n',
    'https://qm.qq.com/cgi-bin/qm/qr?k=',
    'https://qm.qq.com/cgi-bin/qm/qr?k=a&k=b',
    'https://qm.qq.com/cgi-bin/qm/qr?k=a&url=https://other.invalid',
    'https://qm.qq.com/cgi-bin/qm/qr?k=https%3A%2F%2Fother.invalid',
  ])('rejects non-whitelisted link %j before URL normalization', (link) => {
    const result = qqGroupSchema.safeParse({
      ...empty,
      enabled: true,
      number: '1000',
      link,
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0].path).toEqual(['link'])
  })
})
