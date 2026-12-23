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
import { z } from 'zod'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export const WINDOW_MINUTES = 60

const minute = z.object({
  state: z.enum(['good', 'warn', 'bad', 'insufficient', 'empty']),
  success_rate: z.number().min(0).max(100).nullable(),
  sample_count: z.int().nonnegative().optional(),
})

const metrics = minute.extend({
  avg_ttft_ms: z.number().nonnegative().nullable(),
  avg_latency_ms: z.number().nonnegative().nullable(),
  avg_tps: z.number().nonnegative().nullable(),
})

const group = metrics.extend({
  group: z.string().min(1),
  series: z.array(minute).length(WINDOW_MINUTES),
  models: z.array(metrics.extend({ model: z.string().min(1) })),
})

const timestamp = z.int().positive().max(8_640_000_000_000)
const snapshot = z
  .object({
    window_start: timestamp.multipleOf(60),
    window_end: timestamp.multipleOf(60),
    updated_at: timestamp,
    groups: z.array(group),
  })
  .refine((data) => data.window_end - data.window_start === WINDOW_MINUTES * 60)

export type MonitorGroup = z.infer<typeof group>
export type MonitorState = MonitorGroup['state']
export type MonitorSnapshot = z.infer<typeof snapshot>

export async function getGroupMonitor(signal: AbortSignal) {
  const response = await api.get('/api/user/group-monitor', {
    signal,
    // A canceled request must not be shared across permission changes.
    disableDuplicate: true,
  })
  const { data } = z
    .object({
      success: z.literal(true),
      data: z.looseObject({ enabled: z.boolean(), collecting: z.boolean() }),
    })
    .parse(requireServerSuccess(response.data))

  if (!data.enabled) return { status: 'disabled' as const }
  if (!data.collecting) return { status: 'paused' as const }
  return { status: 'active' as const, snapshot: snapshot.parse(data) }
}
