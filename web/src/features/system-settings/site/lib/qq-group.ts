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
import { t } from 'i18next'
import * as z from 'zod'

// Keep these checks in sync with setting/gutsconsole.ParseQQ. Match the
// original text, not a URL parser's normalized host or path.
const maxOptionBytes = 4096
const encoder = new TextEncoder()
const invitationLink =
  /^https:\/\/qm\.qq\.com(?::443)?\/(?:q\/[A-Za-z0-9_-]+\/?|cgi-bin\/qm\/qr\?k=[A-Za-z0-9_-]+)$/

export const qqGroupSchema = z
  .strictObject({
    enabled: z.boolean(),
    name: z
      .string()
      .refine(
        (name) =>
          !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) && [...name.trim()].length <= 20,
        { error: () => t('Use a single line of up to 20 characters') }
      )
      .trim(),
    number: z
      .string()
      .refine((number) => !number || /^[1-9]\d{3,11}$/.test(number), {
        error: () => t('Enter 4–12 digits, starting with a nonzero digit'),
      }),
    link: z.string().refine((link) => !link || invitationLink.test(link), {
      error: () =>
        t('Enter an official QQ invitation link without extra parameters'),
    }),
  })
  .refine((group) => !group.enabled || group.number || group.link, {
    path: ['number'],
    error: () => t('Enter a group number or invitation link before enabling'),
  })
  .refine(
    (group) => encoder.encode(JSON.stringify(group)).length <= maxOptionBytes,
    {
      path: ['link'],
      error: () => t('The QQ invitation link is too long'),
    }
  )

export type QQGroupSettings = z.infer<typeof qqGroupSchema>

const emptyGroup: QQGroupSettings = {
  enabled: false,
  name: '',
  number: '',
  link: '',
}

export function parseQQGroupOption(option: string): QQGroupSettings {
  if (!option || encoder.encode(option).length > maxOptionBytes) {
    return emptyGroup
  }
  try {
    const parsed = qqGroupSchema.safeParse(JSON.parse(option))
    return parsed.success ? parsed.data : emptyGroup
  } catch {
    return emptyGroup
  }
}
