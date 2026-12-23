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
import type { QueryClient } from '@tanstack/react-query'
import { z } from 'zod'

import { api } from '@/lib/api'
import {
  createServerError,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { STATUS_QUERY_KEY } from '@/lib/status-query'

const announcementSchema = z.object({
  version: z.string().min(1),
  source: z.enum(['notice', 'announcement']),
  content: z.string().min(1),
  extra: z.string().optional(),
  type: z.string().optional(),
  publishDate: z.iso.datetime({ offset: true }),
})
const pendingSchema = z.object({
  success: z.literal(true),
  data: z.object({ items: z.array(announcementSchema) }),
})

export type PendingAnnouncement = z.infer<typeof announcementSchema>
export const PENDING_ANNOUNCEMENTS = ['user-announcements'] as const
const ENDPOINT = '/api/user/announcements'

export async function fetchAnnouncements(signal: AbortSignal) {
  const response = await api.get(ENDPOINT, {
    signal,
    timeout: 15_000,
    // An invalidation after ACK must not reuse an earlier in-flight snapshot.
    disableDuplicate: true,
  })
  return pendingSchema.parse(requireServerSuccess(response.data)).data.items
}

export async function acknowledgeAnnouncements(
  versions: string[],
  signal: AbortSignal
) {
  const response = await api.post(
    `${ENDPOINT}/ack`,
    { versions },
    {
      signal,
      timeout: 15_000,
    }
  )
  if (response.data?.success !== true) throw createServerError(response.data)
}

const CHANGE_EVENT = 'new-api:announcements-changed'

// Never relay a user ID, version or a receipt to another tab. A notification
// only tells that tab to consult the server using its own current credentials.
export function refreshAnnouncements(
  client: QueryClient,
  source: PendingAnnouncement['source'] | 'ack'
) {
  void client.invalidateQueries({ queryKey: PENDING_ANNOUNCEMENTS })
  if (source === 'notice') {
    void client.invalidateQueries({ queryKey: ['notice'] })
  }
  if (source === 'announcement') {
    void client.invalidateQueries({ queryKey: STATUS_QUERY_KEY })
  }
  try {
    localStorage.setItem(CHANGE_EVENT, 'refresh')
    localStorage.removeItem(CHANGE_EVENT)
  } catch {
    // Visibility changes and the regular foreground poll also revalidate.
  }
}

export function subscribeToAnnouncementChanges(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === CHANGE_EVENT && event.newValue) refresh()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
