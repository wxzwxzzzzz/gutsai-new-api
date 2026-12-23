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
import {
  focusManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useEffect, useRef, useSyncExternalStore } from 'react'

import { getServerErrorMessage } from '@/lib/server-error-message'
import { STATUS_QUERY_KEY } from '@/lib/status-query'

import {
  acknowledgeAnnouncements,
  fetchAnnouncements,
  PENDING_ANNOUNCEMENTS,
  refreshAnnouncements,
  subscribeToAnnouncementChanges,
  type PendingAnnouncement,
} from './api'

function isVisible() {
  return focusManager.isFocused()
}

export function useAnnouncements(login: string) {
  const client = useQueryClient()
  const queryKey = [...PENDING_ANNOUNCEMENTS, login]
  const visible = useSyncExternalStore(focusManager.subscribe, isVisible)
  const pending = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        return await fetchAnnouncements(signal)
      } catch (error) {
        if (signal.aborted) throw error
        // A background check must not navigate the current page to /500.
        // Leave the previous snapshot in place until the next check succeeds.
        throw new Error(getServerErrorMessage(error))
      }
    },
    gcTime: 0,
    enabled: visible,
    retry: false,
    meta: { errorToast: false },
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 0,
  })

  // React Query keeps equal snapshots referentially stable. A newly due,
  // edited or withdrawn list entry can change the dashboard too. Ask for a
  // fresh public snapshot; never merge account data into that cache.
  const lastItems = useRef<PendingAnnouncement[]>([])
  useEffect(() => {
    if (!pending.data) return
    const previous = lastItems.current
    const current = pending.data
    lastItems.current = current
    const changed = current.some(
      (item) => item.source === 'announcement' && !previous.includes(item)
    )
    const removed = previous.some(
      (item) => item.source === 'announcement' && !current.includes(item)
    )
    if (changed || removed) {
      void client.invalidateQueries(
        { queryKey: STATUS_QUERY_KEY },
        { cancelRefetch: false }
      )
    }
  }, [client, pending.data])

  useEffect(
    () =>
      subscribeToAnnouncementChanges(() => {
        const queryKey = [...PENDING_ANNOUNCEMENTS, login]
        // Even an initial request with no cached data can predate another
        // tab's acknowledgment. Do not join that request on invalidation.
        void client.cancelQueries({ queryKey })
        void client.invalidateQueries({ queryKey })
      }),
    [client, login]
  )

  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const acknowledge = useMutation({
    mutationFn: (versions: string[]) => {
      request.current = new AbortController()
      return acknowledgeAnnouncements(versions, request.current.signal)
    },
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    meta: { errorToast: false },
    onError: () => {
      if (request.current?.signal.aborted) return
      // A withdrawn or superseded version rejects the entire batch. Refresh
      // the outstanding set without silently retrying a changed confirmation.
      void client.invalidateQueries({ queryKey })
    },
    onSuccess: async (_, versions) => {
      if (request.current?.signal.aborted) return
      await client.cancelQueries({ queryKey })
      if (request.current?.signal.aborted) return
      const remaining = client.setQueryData<PendingAnnouncement[]>(
        queryKey,
        (previous) =>
          previous?.filter((item) => !versions.includes(item.version))
      )
      // Our own receipt changes the badge, not public announcement history.
      lastItems.current = remaining ?? []
      refreshAnnouncements(client, 'ack')
    },
  })

  return { pending, acknowledge, visible }
}
