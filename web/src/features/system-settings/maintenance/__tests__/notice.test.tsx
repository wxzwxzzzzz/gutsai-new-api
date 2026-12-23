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
import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { NoticeSection } from '../notice-section'

function Settings() {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <div ref={setActions} />
      <SettingsPageProvider actionsContainer={actions}>
        <NoticeSection defaultValue='System update' />
      </SettingsPageProvider>
    </>
  )
}

test('only saving changed Notice content publishes a change and clearing it withdraws it', async () => {
  const user = userEvent.setup()
  const client = createAppQueryClient()
  vi.spyOn(api, 'put').mockResolvedValue({ data: { success: true } })
  render(
    <QueryClientProvider client={client}>
      <Settings />
    </QueryClientProvider>
  )
  const save = screen.getByRole('button', { name: 'Save notice' })
  const content = screen.getByRole('textbox', { name: 'Announcement content' })
  expect(save).toBeDisabled()
  await user.type(content, ' complete')
  expect(api.put).not.toHaveBeenCalled()
  await user.click(save)
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith('/api/option/', {
      key: 'Notice',
      value: 'System update complete',
    })
  )
  await waitFor(() => expect(save).toBeDisabled())
  await user.clear(content)
  await user.click(save)
  await waitFor(() =>
    expect(api.put).toHaveBeenLastCalledWith('/api/option/', {
      key: 'Notice',
      value: '',
    })
  )
  client.clear()
})
