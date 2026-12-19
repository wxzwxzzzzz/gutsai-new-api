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
import { z } from 'zod'

const queueMode = z.enum(['off', 'observe', 'enforce'])

export const requestQueueSnapshot = z.object({
  config: z.object({
    mode: queueMode.default('off'),
    groups: z.array(z.string()).default([]),
    channel_ids: z.array(z.number()).default([]),
    medium_mib: z.number().default(8),
    large_mib: z.number().default(64),
    max_concurrent: z.number().default(2),
    per_user: z.number().default(1),
    max_waiting: z.number().default(10),
    wait_seconds: z.number().default(60),
    memory_guard: z.boolean().default(true),
  }),
  stats: z.object({
    active: z.number(),
    waiting: z.number(),
    waiting_users: z.number(),
    admitted: z.number(),
    rejected: z.number(),
    cancelled: z.number(),
    timed_out: z.number(),
    average_wait_ms: z.number(),
    available_mib: z.number(),
    effective_limit: z.number(),
    bypassed: z.number(),
    normal: z.number(),
    medium: z.number(),
    large: z.number(),
    unknown: z.number(),
    top_user_id: z.number(),
    top_active: z.number(),
  }),
})

export type RequestQueueSnapshot = z.infer<typeof requestQueueSnapshot>
export type RequestQueueConfig = RequestQueueSnapshot['config']

export function queueModeLabels(t: TFunction) {
  return {
    off: t('Off'),
    observe: t('Observe (no queue)'),
    enforce: t('Enforce'),
  }
}

// Only a blank list means no entries. Keep empty items for validation.
function queueEntries(text: string): string[] {
  return text.trim() ? text.split(',').map((item) => item.trim()) : []
}

export function createQueueFormSchema(t: TFunction) {
  const encoder = new TextEncoder()
  const whole = t('Enter a whole number')
  const integer = (max: number, min = 1) => {
    const range = t('Allowed range: {{min}} to {{max}}', { min, max })
    return z.number({ error: whole }).int(whole).min(min, range).max(max, range)
  }
  return z
    .object({
      mode: queueMode,
      groups: z.string(),
      channel_ids: z.string(),
      medium_mib: integer(1023),
      large_mib: integer(1024, 2),
      max_concurrent: integer(32),
      per_user: integer(32),
      max_waiting: integer(200),
      wait_seconds: integer(120),
      memory_guard: z.boolean(),
    })
    .superRefine((values, ctx) => {
      const groups = queueEntries(values.groups)
      const ids = queueEntries(values.channel_ids)
      const required = values.mode !== 'off'
      if (
        (required && !groups.length) ||
        groups.length > 64 ||
        new Set(groups).size !== groups.length ||
        groups.some(
          (name) =>
            !name ||
            name.toLowerCase() === 'auto' ||
            /[*\p{Cc}]/u.test(name) ||
            encoder.encode(name).length > 192
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['groups'],
          message: t(
            'Enter 1–64 unique group names, up to 192 bytes each. No auto, * or empty entries.'
          ),
        })
      }
      if (
        (required && !ids.length) ||
        ids.length > 64 ||
        ids.some(
          (id) => !/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 2147483647
        ) ||
        new Set(ids.map(Number)).size !== ids.length
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['channel_ids'],
          message: t(
            'Enter 1–64 unique channel IDs, each an integer from 1 to 2147483647.'
          ),
        })
      }
      if (values.medium_mib >= values.large_mib) {
        ctx.addIssue({
          code: 'custom',
          path: ['large_mib'],
          message: t('The large threshold must exceed the medium threshold.'),
        })
      }
      if (values.per_user > values.max_concurrent) {
        ctx.addIssue({
          code: 'custom',
          path: ['per_user'],
          message: t('Per-user concurrency cannot exceed global concurrency.'),
        })
      }
    })
}

type QueueFormValues = z.infer<ReturnType<typeof createQueueFormSchema>>

export function queueFormValues(config: RequestQueueConfig): QueueFormValues {
  return {
    ...config,
    groups: config.groups.join(', '),
    channel_ids: config.channel_ids.join(', '),
  }
}

export function queueConfig(values: QueueFormValues): RequestQueueConfig {
  return {
    ...values,
    groups: queueEntries(values.groups),
    channel_ids: queueEntries(values.channel_ids).map(Number),
  }
}
