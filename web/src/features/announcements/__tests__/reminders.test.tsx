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
import { webcrypto } from 'node:crypto'

import {
  focusManager,
  QueryClientProvider,
  type QueryClient,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { Dialog } from '@/components/dialog'
import { NotificationPopover } from '@/components/notification-popover'
import { Button } from '@/components/ui/button'
import { useNotifications } from '@/hooks/use-notifications'
import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'
import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { useAuthStore } from '@/stores/auth-store'

import { AnnouncementInbox } from '../announcement-inbox'
import type { PendingAnnouncement } from '../api'

const notice: PendingAnnouncement = {
  version: 'notice-v1',
  source: 'notice',
  content: 'Maintenance tonight',
  publishDate: '2026-01-03T15:04:05Z',
}
const post: PendingAnnouncement = {
  version: 'list-v1',
  source: 'announcement',
  content: 'Service resumed',
  type: 'success',
  extra: 'Details below',
  publishDate: '2026-01-04T04:05:06+08:00',
}
const status = {
  announcements_enabled: true,
  announcements: [
    { id: 1, content: 'Archived', publishDate: '2024-08-09T10:00:00Z' },
  ],
}
const pendingPath = '/api/user/announcements'
const dialogName = { name: 'New announcements' }
const getAnimations = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getAnimations'
)

let client: QueryClient
let pending: PendingAnnouncement[]
let checks: number
function signIn(id: number, sid: string) {
  useAuthStore.getState().auth.setBundle({
    user: { id, username: `reader-${id}`, role: 1 },
    session: {
      sid,
      current: true,
      login_method: 'password',
      ip: '',
      user_agent: '',
      created_at: 1,
      last_active_at: 1,
      expires_at: 2,
    },
    access_token: 'test-access',
    token_type: 'Bearer',
    access_expires_at: 2,
  })
}

function Bell() {
  const inbox = useNotifications()
  return (
    <NotificationPopover
      open={inbox.popoverOpen}
      onOpenChange={inbox.setPopoverOpen}
      unreadCount={inbox.unreadCount}
      activeTab={inbox.activeTab}
      onTabChange={inbox.setActiveTab}
      notice={inbox.notice}
      announcements={inbox.announcements}
      loading={inbox.loading}
    />
  )
}

function Console(props: { children?: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <AnnouncementInbox>
        <Bell />
      </AnnouncementInbox>
      {props.children}
    </QueryClientProvider>
  )
}

function anotherTabUpdated() {
  fireEvent(
    window,
    new StorageEvent('storage', {
      key: 'new-api:announcements-changed',
      newValue: 'refresh',
    })
  )
}

beforeEach(() => {
  // jsdom lacks the Web Animations API used by the bell's ScrollArea.
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  })
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  client = createAppQueryClient()
  client.setQueryData(STATUS_QUERY_KEY, status)
  client.setQueryData(['notice'], { success: true, data: 'Public notice' })
  focusManager.setFocused(true)
  signIn(5, 'first-login')
  pending = [notice]
  checks = 0
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === pendingPath) {
      checks++
      return { data: { success: true, data: { items: pending } } }
    }
    return {
      data: {
        success: true,
        data: url === '/api/notice' ? 'Public notice' : status,
      },
    }
  })
  vi.spyOn(api, 'post').mockResolvedValue({ data: { success: true } })
})

afterEach(() => {
  cleanup()
  if (getAnimations) {
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', getAnimations)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
  }
  client.clear()
  useAuthStore.getState().auth.reset()
  localStorage.clear()
  sessionStorage.clear()
  focusManager.setFocused(undefined)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('the authenticated inbox skips anonymous requests and does not turn public history into a pending reminder', async () => {
  useAuthStore.getState().auth.reset()
  pending = []
  render(<Console />)
  expect(checks).toBe(0)
  act(() => signIn(12, 'fresh-login'))
  await waitFor(() => expect(checks).toBe(1))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Notifications' }))
  expect(await screen.findByText('Public notice')).toBeVisible()
  expect(api.post).not.toHaveBeenCalled()
})

test('all pending versions appear newest first with sanitized rich text, scrollable content and a separate keyboard action', async () => {
  const user = userEvent.setup()
  localStorage.setItem(
    'notification-storage',
    JSON.stringify({
      state: {
        lastReadNotice: notice.content,
        readAnnouncementKeys: ['id:1'],
        closedUntilDate: new Date().toDateString(),
      },
    })
  )
  pending = [
    {
      ...post,
      content: '**Complete**<script>hidden()</script>',
      extra: '<a href="/details">Details</a>',
    },
    ...Array.from({ length: 20 }, (_, i) => ({
      ...post,
      version: `item-${i}`,
      content: `Post ${i}`,
    })),
    { ...notice, content: 'x'.repeat(3000) },
  ]
  const versions = pending.map((item) => item.version)
  render(<Console />)
  const dialog = await screen.findByRole('dialog', dialogName)
  const list = within(dialog).getByRole('list', dialogName)
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(22)
  expect(rows[0].querySelector('strong')).toHaveTextContent('Complete')
  expect(rows[0].querySelector('script')).toBeNull()
  expect(
    within(rows[0]).getByRole('link', { name: 'Details' })
  ).toHaveAttribute('rel', 'noopener noreferrer')
  expect(within(rows[0]).getByRole('time')).toHaveTextContent(
    /ago · \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/
  )
  expect(rows.at(-1)).toHaveTextContent('x'.repeat(3000))
  expect(list.closest('.overflow-y-auto')).toHaveClass(
    'min-h-0',
    'overscroll-contain'
  )
  expect(dialog).toHaveClass('overflow-hidden', 'sm:max-w-lg')
  const confirm = within(dialog).getByRole('button', { name: 'Got it' })
  expect(confirm.closest('[data-slot="dialog-footer"]')).toHaveClass(
    'flex-shrink-0'
  )
  expect(list.closest('.overflow-y-auto')).not.toContainElement(confirm)
  await waitFor(() => expect(confirm).toHaveFocus())
  pending = []
  await user.keyboard('{Enter}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  )
  expect(api.post).toHaveBeenCalledExactlyOnceWith(
    `${pendingPath}/ack`,
    { versions },
    expect.anything()
  )
  expect(client.getQueryData(STATUS_QUERY_KEY)).toEqual(status)
  expect(
    screen.getByRole('button', { name: 'Notifications' })
  ).not.toHaveTextContent('22')
})

test('temporary close keeps the badge, permits reviewing from the bell, and never confirms while browsing history', async () => {
  const user = userEvent.setup()
  render(<Console />)
  await user.click(
    within(await screen.findByRole('dialog', dialogName)).getByRole('button', {
      name: 'Close',
    })
  )
  const bell = screen.getByRole('button', { name: 'Notifications' })
  expect(bell).toHaveTextContent('1')
  await user.click(bell)
  await user.click(
    await screen.findByRole('button', { name: 'Announcement history' })
  )
  await user.click(await screen.findByRole('tab', { name: 'Timeline' }))
  expect(await screen.findByText('Archived')).toBeVisible()
  await user.keyboard('{Escape}')
  expect(bell).toHaveTextContent('1')
  expect(api.post).not.toHaveBeenCalled()
})

test('Escape survives a remount for this login without hiding later posts or suppressing the next login', async () => {
  const user = userEvent.setup()
  const view = render(<Console />)
  await screen.findByRole('dialog', dialogName)
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  expect(JSON.stringify(sessionStorage)).not.toContain('first-login')
  expect(JSON.stringify(sessionStorage)).not.toContain(notice.content)
  view.unmount()
  pending = [post, notice]
  render(<Console />)
  const next = await screen.findByRole('dialog', dialogName)
  expect(next).toHaveTextContent(post.content)
  expect(next).not.toHaveTextContent(notice.content)
  await user.keyboard('{Escape}')
  act(() => signIn(5, 'next-login'))
  const reopened = await screen.findByRole('dialog', dialogName)
  expect(reopened).toHaveTextContent(notice.content)
  expect(reopened).toHaveTextContent(post.content)
  expect(api.post).not.toHaveBeenCalled()
})

test('another tab only triggers a fresh authenticated check; withdrawn or confirmed versions disappear', async () => {
  render(<Console />)
  await screen.findByRole('dialog', dialogName)
  anotherTabUpdated()
  await waitFor(() => expect(checks).toBe(2))
  expect(screen.getByText(notice.content)).toBeVisible()
  pending = []
  anotherTabUpdated()
  await waitFor(() =>
    expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  )
  expect(api.post).not.toHaveBeenCalled()
})

test('a newly due list entry refreshes the dashboard from public status without copying private versions', async () => {
  pending = []
  render(<Console />)
  await waitFor(() => expect(checks).toBe(1))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  const published = {
    id: 2,
    content: post.content,
    publishDate: post.publishDate,
  }
  const updated = {
    ...status,
    announcements: [published, ...status.announcements],
  }
  pending = [post]
  vi.mocked(api.get).mockImplementation(async (url) => ({
    data: {
      success: true,
      data: url === pendingPath ? { items: pending } : updated,
    },
  }))
  anotherTabUpdated()
  expect(await screen.findByText(post.content)).toBeVisible()
  await waitFor(() =>
    expect(client.getQueryData(STATUS_QUERY_KEY)).toEqual(updated)
  )
  expect(localStorage.getItem('status')).not.toContain(post.version)
})

test('a late pending response for the previous login cannot reopen its announcement in the next account', async () => {
  let finish!: () => void
  vi.mocked(api.get).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ data: { success: true, data: { items: [notice] } } })
      })
  )
  render(<Console />)
  await waitFor(() => expect(api.get).toHaveBeenCalledOnce())
  pending = [post]
  act(() => signIn(7, 'second-login'))
  expect(await screen.findByText(post.content)).toBeVisible()
  await act(async () => finish())
  expect(vi.mocked(api.get).mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(screen.queryByText(notice.content)).toBeNull()
  expect(screen.getByText(post.content)).toBeVisible()
})

test('a failed foreground check keeps the last batch and the next check can still withdraw it', async () => {
  render(<Console />)
  await screen.findByRole('dialog', dialogName)
  vi.mocked(api.get).mockRejectedValueOnce(new Error('Offline'))
  anotherTabUpdated()
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.getByText(notice.content)).toBeVisible()
  pending = []
  anotherTabUpdated()
  await waitFor(() =>
    expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  )
  expect(api.post).not.toHaveBeenCalled()
})

test('a rejected stale receipt refreshes the replacement without confirming it', async () => {
  const user = userEvent.setup()
  render(<Console />)
  const confirm = await screen.findByRole('button', { name: 'Got it' })
  pending = [post]
  vi.mocked(api.post).mockResolvedValueOnce({
    data: {
      success: false,
      message_key: 'Announcements have changed. Refresh and try again.',
    },
  })
  await user.click(confirm)
  expect(await screen.findByText(post.content)).toBeVisible()
  expect(screen.queryByText(notice.content)).toBeNull()
  expect(api.post).toHaveBeenCalledExactlyOnceWith(
    `${pendingPath}/ack`,
    { versions: ['notice-v1'] },
    expect.anything()
  )
})

test('a failed acknowledgment keeps the displayed version for explicit retry', async () => {
  const user = userEvent.setup()
  vi.mocked(api.post).mockResolvedValueOnce({
    data: { success: false, message: 'Confirmation unavailable' },
  })
  render(<Console />)
  await user.click(await screen.findByRole('button', { name: 'Got it' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Confirmation unavailable'
  )
  expect(screen.getByText(notice.content)).toBeVisible()
  pending = []
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  )
  expect(api.post).toHaveBeenCalledTimes(2)
  expect(api.post).toHaveBeenLastCalledWith(
    `${pendingPath}/ack`,
    { versions: ['notice-v1'] },
    expect.anything()
  )
})

test('posts received while reading and during confirmation remain in the next batch, without double submission', async () => {
  const user = userEvent.setup()
  let finish!: () => void
  vi.mocked(api.post).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ data: { success: true } })
      })
  )
  render(<Console />)
  const first = await screen.findByRole('dialog', dialogName)
  pending = [post, notice]
  anotherTabUpdated()
  await waitFor(() => expect(checks).toBe(2))
  expect(first).not.toHaveTextContent(post.content)
  await user.dblClick(screen.getByRole('button', { name: 'Got it' }))
  expect(
    await screen.findByRole('button', { name: 'Saving...' })
  ).toBeDisabled()
  expect(api.post).toHaveBeenCalledExactlyOnceWith(
    `${pendingPath}/ack`,
    { versions: ['notice-v1'] },
    expect.anything()
  )
  pending = [{ ...post, version: 'list-v2', content: 'Just published' }, post]
  await act(async () => finish())
  await screen.findByText('Just published')
  expect(screen.getByText(post.content)).toBeVisible()
  expect(screen.queryByText(notice.content)).toBeNull()
  expect(api.post).toHaveBeenCalledOnce()
})

test('switching accounts aborts an outstanding acknowledgment and isolates the next user', async () => {
  const user = userEvent.setup()
  let finish!: () => void
  vi.mocked(api.post).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ data: { success: true } })
      })
  )
  render(<Console />)
  await user.click(await screen.findByRole('button', { name: 'Got it' }))
  await screen.findByRole('button', { name: 'Saving...' })
  pending = [post]
  act(() => signIn(6, 'another-user'))
  expect(screen.queryByText(notice.content)).toBeNull()
  expect(vi.mocked(api.post).mock.calls[0][2]?.signal?.aborted).toBe(true)
  await act(async () => finish())
  expect(await screen.findByText(post.content)).toBeVisible()
  expect(api.post).toHaveBeenCalledOnce()
})

function Payment() {
  const [open, setOpen] = useState(true)
  return (
    <Dialog open={open} onOpenChange={setOpen} title='Payment'>
      <Button type='button' onClick={() => setOpen(false)}>
        Finish
      </Button>
    </Dialog>
  )
}

test('a payment dialog keeps focus until it closes, then the deferred announcement appears', async () => {
  const user = userEvent.setup()
  render(
    <Console>
      <Payment />
    </Console>
  )
  await screen.findByRole('dialog', { name: 'Payment' })
  await waitFor(() => expect(checks).toBe(1))
  expect(screen.queryByRole('dialog', dialogName)).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Finish' }))
  expect(await screen.findByRole('dialog', dialogName)).toHaveTextContent(
    notice.content
  )
})

test('a hidden console waits for visibility and pauses its one-minute foreground checks', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  pending = []
  focusManager.setFocused(false)
  render(<Console />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(checks).toBe(0)
  await act(async () => focusManager.setFocused(true))
  expect(checks).toBe(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(59_999)
  })
  expect(checks).toBe(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(checks).toBe(2)
  act(() => focusManager.setFocused(false))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000)
  })
  expect(checks).toBe(2)
  pending = [post]
  await act(async () => focusManager.setFocused(true))
  expect(checks).toBe(3)
  vi.useRealTimers()
  expect(await screen.findByText(post.content)).toBeVisible()
})
