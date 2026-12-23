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
import { useEffect, useState, type ReactNode } from 'react'

import { useAuthStore } from '@/stores/auth-store'
import {
  NotificationInbox,
  useAnnouncementDismissals,
} from '@/stores/notification-store'

import { AnnouncementDialog } from './announcement-dialog'
import { useAnnouncements } from './use-announcements'

type Batch = {
  versions: string[]
  showHistory?: () => void
}

const OPEN_DIALOG =
  'dialog[open], :is([role="dialog"], [role="alertdialog"]):not([hidden], [data-closed], [aria-hidden="true"])'

function SessionInbox(props: { login: string; children: ReactNode }) {
  const { pending, acknowledge, visible } = useAnnouncements(props.login)
  const { dismissed, dismiss } = useAnnouncementDismissals(props.login)
  const [batch, setBatch] = useState<Batch | null>(null)
  const items = pending.data ?? []
  // A refresh can withdraw a displayed version, never append unseen ones to
  // the confirmation in progress. New versions start a separate batch.
  const shown = items.filter((item) => batch?.versions.includes(item.version))
  const reset = acknowledge.reset
  useEffect(() => {
    if (acknowledge.isPending) return
    if (batch && shown.length) return
    if (!visible || !dismissed || !pending.data || pending.isFetching) return
    const versions = pending.data
      .map((item) => item.version)
      .filter((version) => !dismissed.includes(version))
    if (!versions.length && !batch) return

    // Allow portal mounts from this render to finish before checking for a
    // payment or verification dialog. Observe only while one blocks a reminder.
    const showWhenFree = () => {
      if (document.querySelector(OPEN_DIALOG)) return
      observer.disconnect()
      reset()
      setBatch({ versions })
    }
    const observer = new MutationObserver(showWhenFree)
    const frame = window.requestAnimationFrame(() => {
      if (batch) {
        setBatch(null)
        reset()
        return
      }
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributeFilter: [
          'hidden',
          'open',
          'role',
          'aria-hidden',
          'data-closed',
        ],
      })
      showWhenFree()
    })
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [
    visible,
    pending.data,
    pending.isFetching,
    dismissed,
    batch,
    shown.length,
    acknowledge.isPending,
    reset,
  ])

  const close = () => {
    if (acknowledge.isPending) return
    dismiss(shown.map((item) => item.version))
    setBatch(null)
    reset()
  }
  const notices = items.filter((item) => item.source === 'notice').length

  return (
    <NotificationInbox.Provider
      value={{
        notices,
        announcements: items.length - notices,
        review: (showHistory) =>
          setBatch({
            versions: items.map((item) => item.version),
            showHistory,
          }),
      }}
    >
      {props.children}
      {batch && shown.length > 0 && (
        <AnnouncementDialog
          items={shown}
          saving={acknowledge.isPending}
          error={acknowledge.error}
          onDismiss={close}
          onHistory={
            batch.showHistory &&
            (() => {
              close()
              batch.showHistory?.()
            })
          }
          onConfirm={() =>
            acknowledge.mutate(shown.map((item) => item.version))
          }
        />
      )}
    </NotificationInbox.Provider>
  )
}

/** Key all transient state, including open dialogs, to this login. */
export function AnnouncementInbox(props: { children: ReactNode }) {
  const login = useAuthStore(({ auth }) =>
    auth.user?.id && auth.session?.sid && auth.accessToken
      ? `${auth.user.id}:${auth.session.sid}`
      : null
  )
  if (!login) return props.children
  return (
    <SessionInbox key={login} login={login}>
      {props.children}
    </SessionInbox>
  )
}
