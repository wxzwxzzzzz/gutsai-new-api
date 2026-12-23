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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useMemo, useState } from 'react'

import type { AnnouncementItem } from '@/features/dashboard/types'
import { useStatus } from '@/hooks/use-status'
import { getNotice } from '@/lib/api'
import dayjs from '@/lib/dayjs'
import { requireServerSuccess } from '@/lib/server-error-message'
import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { NotificationInbox } from '@/stores/notification-store'

type NotificationTab = 'notice' | 'announcements'

/** The bell shows public history. Only the console inbox can supply a badge. */
export function useNotifications() {
  const inbox = useContext(NotificationInbox)
  const client = useQueryClient()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<NotificationTab>('notice')

  const {
    data: noticeResponse,
    isLoading: noticeLoading,
    refetch: refetchNotice,
  } = useQuery({
    queryKey: ['notice'],
    queryFn: async () => requireServerSuccess(await getNotice()),
    staleTime: 1000 * 60 * 5,
  })

  const { status, loading: statusLoading } = useStatus()
  const announcements = useMemo<AnnouncementItem[]>(() => {
    if (
      !status?.announcements_enabled ||
      !Array.isArray(status.announcements)
    ) {
      return []
    }
    // Older cached /api/status snapshots can still contain scheduled posts.
    const now = dayjs().valueOf()
    return status.announcements.filter(
      (item: AnnouncementItem) =>
        item?.publishDate && Date.parse(item.publishDate) <= now
    )
  }, [status])

  const unreadNoticeCount = inbox?.notices ?? 0
  const unreadAnnouncementsCount = inbox?.announcements ?? 0
  const unreadCount = unreadNoticeCount + unreadAnnouncementsCount

  const openPopover = (tab?: NotificationTab) => {
    const showHistory = () => {
      setActiveTab(tab ?? activeTab)
      setPopoverOpen(true)
      void refetchNotice()
      void client.invalidateQueries({ queryKey: STATUS_QUERY_KEY })
    }
    if (inbox && unreadCount > 0) {
      inbox.review(showHistory)
    } else {
      showHistory()
    }
  }

  return {
    notice: noticeResponse?.success ? (noticeResponse.data || '').trim() : '',
    announcements,
    loading: noticeLoading || statusLoading,
    unreadCount,
    unreadNoticeCount,
    unreadAnnouncementsCount,
    popoverOpen,
    setPopoverOpen: (open: boolean) =>
      open ? openPopover() : setPopoverOpen(false),
    activeTab,
    setActiveTab,
    openPopover,
    closePopover: () => setPopoverOpen(false),
    refetchNotice,
  }
}
