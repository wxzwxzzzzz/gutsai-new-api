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
import { z } from 'zod'

export const DEFAULT_GROUP_MONITOR = '{"enabled":true,"groups":[]}'
export const MAX_MONITOR_GROUPS = 256

const withinSizeLimit = (raw: string) =>
  new TextEncoder().encode(raw).length <= 65_536

export const monitorGroupName = z
  .string()
  .refine(
    (name) =>
      name.length > 0 &&
      name !== 'auto' &&
      name.trim() === name &&
      !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) &&
      [...name].length <= 64
  )

export const groupMonitorSchema = z
  .strictObject({
    enabled: z.boolean(),
    groups: z
      .array(monitorGroupName)
      .max(MAX_MONITOR_GROUPS)
      .refine((groups) => new Set(groups).size === groups.length),
  })
  .refine((value) => withinSizeLimit(JSON.stringify(value)), {
    error: () => t('The monitor list is too large. Remove some groups.'),
  })

export type GroupMonitorConfig = z.infer<typeof groupMonitorSchema>

// An invalid allowlist must never be interpreted as permission to show all groups.
export function parseGroupMonitorOption(
  raw: string
): GroupMonitorConfig | null {
  if (!withinSizeLimit(raw)) return null
  try {
    const result = groupMonitorSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : null
  } catch {
    return null
  }
}
