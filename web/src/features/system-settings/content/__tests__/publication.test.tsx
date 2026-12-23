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
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'

import { AnnouncementsSection } from '../announcements-section'

const entry = {
  id: 1,
  content: 'Maintenance',
  publishDate: '2025-05-05T00:00:00Z',
  type: 'warning',
  extra: 'Only the console',
  notifyNonce: 'original',
}

let client: QueryClient
beforeEach(() => {
  client = createAppQueryClient()
  vi.spyOn(api, 'put').mockResolvedValue({ data: { success: true } })
})

afterEach(() => {
  client.clear()
  localStorage.clear()
})

function renderSection(data = JSON.stringify([entry])) {
  render(
    <QueryClientProvider client={client}>
      <AnnouncementsSection enabled data={data} />
    </QueryClientProvider>
  )
  return userEvent.setup()
}

function submittedList() {
  const [url, body] = vi.mocked(api.put).mock.lastCall ?? []
  expect(url).toBe('/api/option/')
  expect(body).toMatchObject({ key: 'console_setting.announcements' })
  return JSON.parse((body as { value: string }).value)
}

test('ordinary edits remain drafts and preserve the publication ID and nonce on save', async () => {
  const user = renderSection()
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const editor = within(await screen.findByRole('dialog'))
  expect(
    editor.getByRole('switch', { name: 'Edit and notify again' })
  ).not.toBeChecked()
  await user.type(editor.getByRole('textbox', { name: 'Content' }), ' complete')
  await user.click(editor.getByRole('button', { name: 'Update' }))
  expect(api.put).not.toHaveBeenCalled()
  await user.click(await screen.findByRole('button', { name: 'Save Settings' }))
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
  expect(submittedList()).toEqual([
    { ...entry, content: 'Maintenance complete' },
  ])
})

test('an explicit resend changes the nonce only for the chosen row and retries the same draft after a failed save', async () => {
  const legacy = {
    ...entry,
    id: 'legacy',
    content: 'Other news',
    notifyNonce: undefined,
  }
  const user = renderSection(JSON.stringify([entry, legacy]))
  vi.mocked(api.put).mockResolvedValueOnce({
    data: { success: false, message: 'Not saved' },
  })
  await user.click(
    within(screen.getByRole('row', { name: /Maintenance/ })).getByRole(
      'button',
      { name: 'Edit' }
    )
  )
  const editor = within(await screen.findByRole('dialog'))
  await user.click(
    editor.getByRole('switch', { name: 'Edit and notify again' })
  )
  await user.click(editor.getByRole('button', { name: 'Update' }))
  expect(api.put).not.toHaveBeenCalled()
  const save = await screen.findByRole('button', { name: 'Save Settings' })
  await user.click(save)
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
  const draft = submittedList()
  expect(draft[0]).toEqual({ ...entry, notifyNonce: expect.any(String) })
  expect(draft[0].notifyNonce).not.toBe(entry.notifyNonce)
  expect(draft[1]).toEqual(legacy)
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2))
  expect(submittedList()).toEqual(draft)
  await waitFor(() => expect(save).toBeDisabled())
})

test('a new entry validates blank content, stays local until save and never reuses the withdrawn ID', async () => {
  const user = renderSection()
  await user.click(screen.getByRole('checkbox', { name: 'Select all' }))
  await user.click(screen.getByRole('button', { name: /Delete \(1\)/ }))
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Delete',
    })
  )
  await user.click(
    await screen.findByRole('button', { name: 'Add Announcement' })
  )
  const editor = within(await screen.findByRole('dialog'))
  const content = editor.getByRole('textbox', { name: 'Content' })
  await user.type(content, '  ')
  await user.click(editor.getByRole('button', { name: 'Add' }))
  expect(content).toBeInvalid()
  await user.clear(content)
  await user.type(content, 'Replacement')
  await user.click(editor.getByRole('button', { name: 'Add' }))
  expect(api.put).not.toHaveBeenCalled()
  await user.click(await screen.findByRole('button', { name: 'Save Settings' }))
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce())
  const saved = submittedList()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    content: 'Replacement',
    notifyNonce: expect.any(String),
  })
  expect(saved[0].id).not.toBe(entry.id)
})

test('disabling the panel saves only the switch, not a publication or receipt', async () => {
  const user = renderSection()
  const toggle = screen.getByRole('switch', { name: 'Enabled' })
  await user.click(toggle)
  await waitFor(() => expect(toggle).not.toBeChecked())
  expect(api.put).toHaveBeenCalledExactlyOnceWith('/api/option/', {
    key: 'console_setting.announcements_enabled',
    value: false,
  })
})
