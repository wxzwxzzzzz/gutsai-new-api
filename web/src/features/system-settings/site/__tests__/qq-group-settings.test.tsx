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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import {
  HEADER_NAV_DEFAULT,
  serializeHeaderNavModules,
} from '../../maintenance/config'
import { HeaderNavigationSection } from '../../maintenance/header-navigation-section'

const saved = { enabled: true, name: 'Study', number: '1000', link: '' }
const link = 'https://qm.qq.com/cgi-bin/qm/qr?k=Test_1-X'

function renderNavigation(option = '') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const request = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  const navigation = (value: string) => (
    <QueryClientProvider client={client}>
      <HeaderNavigationSection
        config={{ ...HEADER_NAV_DEFAULT }}
        initialSerialized={serializeHeaderNavModules(HEADER_NAV_DEFAULT)}
        qqGroupOption={value}
      />
    </QueryClientProvider>
  )
  const view = render(navigation(option))
  async function openSettings() {
    await user.click(screen.getByRole('button', { name: 'QQ group settings' }))
    return within(
      await screen.findByRole('dialog', { name: 'QQ group settings' })
    )
  }
  return {
    user,
    request,
    client,
    openSettings,
    refresh: (value: string) => view.rerender(navigation(value)),
  }
}

describe('QQ group settings in header navigation', () => {
  it('keeps dependent navigation switches in sync when the QQ option refreshes', async () => {
    const { user, refresh } = renderNavigation()
    await user.click(screen.getByRole('switch', { name: 'Model Square' }))
    refresh(JSON.stringify(saved))
    const models = screen.getByRole('switch', {
      name: 'Require login to view models',
    })
    expect(models).toHaveAttribute('aria-disabled', 'true')
    expect(
      screen.getByRole('switch', { name: 'Require login to view rankings' })
    ).not.toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('switch', { name: 'Model Square' }))
    expect(models).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('starts disabled and shows a local preview without saving or opening an invitation', async () => {
    const { user, openSettings, request } = renderNavigation()
    const dialog = await openSettings()
    expect(dialog.getByRole('switch')).not.toBeChecked()
    for (const field of dialog.getAllByRole('textbox')) {
      expect(field).toHaveValue('')
    }
    expect(dialog.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.type(dialog.getByLabelText('Button label'), 'Draft')
    await user.type(dialog.getByLabelText('QQ invitation link'), link)
    expect(dialog.getByText('Draft')).toBeVisible()
    expect(dialog.queryByRole('link')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect((await openSettings()).getByLabelText('Button label')).toHaveValue(
      ''
    )
    expect(request).not.toHaveBeenCalled()
  })

  it('does not enable an empty group and directs the user to a contact field', async () => {
    const { user, openSettings, request } = renderNavigation()
    const dialog = await openSettings()
    await user.click(
      dialog.getByRole('switch', { name: 'Show in the console header' })
    )
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    const number = dialog.getByLabelText('QQ group number')
    await waitFor(() => expect(number).toHaveAttribute('aria-invalid', 'true'))
    expect(number).toHaveAccessibleDescription(
      'Enter a group number or invitation link before enabling'
    )
    await user.type(dialog.getByLabelText('QQ invitation link'), link)
    await waitFor(() => expect(number).toHaveAttribute('aria-invalid', 'false'))
    expect(request).not.toHaveBeenCalled()
  })

  it('preserves a pasted newline for validation and blocks the invalid link even with a valid number', async () => {
    const { user, openSettings, request } = renderNavigation(
      JSON.stringify(saved)
    )
    const dialog = await openSettings()
    const input = dialog.getByLabelText('QQ invitation link')
    await user.click(input)
    await user.paste(`${link}\n`)
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(input).toHaveAccessibleDescription(
      'Enter an official QQ invitation link without extra parameters'
    )
    expect(request).not.toHaveBeenCalled()
  })

  it('saves the QQ option alone, refreshes console features and preserves unsaved navigation edits', async () => {
    const { user, openSettings, request, client, refresh } = renderNavigation()
    const key = ['console-features', 1]
    client.setQueryData(key, { monitor_enabled: false, qq_group: null })
    await user.click(screen.getByRole('switch', { name: 'Home' }))
    const dialog = await openSettings()
    await user.click(dialog.getByRole('switch'))
    await user.type(dialog.getByLabelText('Button label'), ' Study ')
    await user.type(dialog.getByLabelText('QQ group number'), saved.number)
    await user.type(dialog.getByLabelText('QQ invitation link'), link)
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    const value = JSON.stringify({ ...saved, link })
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('/api/option/', {
      key: 'GutsQQGroup',
      value,
    })
    expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    refresh(value)
    expect(screen.getByRole('switch', { name: 'Home' })).not.toBeChecked()
    expect(
      (await openSettings()).getByLabelText('QQ invitation link')
    ).toHaveValue(link)
  })

  it('can disable an existing group without deleting the saved contact details', async () => {
    const { user, openSettings, request } = renderNavigation(
      JSON.stringify(saved)
    )
    const dialog = await openSettings()
    const toggle = dialog.getByRole('switch')
    expect(toggle).toBeChecked()
    await user.click(toggle)
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/api/option/', {
        key: 'GutsQQGroup',
        value: JSON.stringify({ ...saved, enabled: false }),
      })
    )
  })

  it('locks a link-only draft until the option save succeeds', async () => {
    const { user, openSettings, request } = renderNavigation()
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    request.mockImplementationOnce(async () => {
      await pending
      return { data: { success: true } }
    })
    const dialog = await openSettings()
    await user.click(dialog.getByRole('switch'))
    await user.type(dialog.getByLabelText('QQ invitation link'), link)
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    expect(
      await dialog.findByRole('button', { name: 'Saving...' })
    ).toBeDisabled()
    expect(dialog.getByLabelText('QQ invitation link')).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeVisible()
    finish()
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(request).toHaveBeenCalledWith('/api/option/', {
      key: 'GutsQQGroup',
      value: JSON.stringify({ enabled: true, name: '', number: '', link }),
    })
  })

  it('leaves rejected changes editable and allows retrying the same draft', async () => {
    const { user, openSettings, request } = renderNavigation(
      JSON.stringify(saved)
    )
    request.mockResolvedValueOnce({
      data: { success: false, message: 'Setting rejected' },
    })
    const dialog = await openSettings()
    await user.type(dialog.getByLabelText('QQ invitation link'), link)
    await user.click(dialog.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    const retry = await dialog.findByRole('button', { name: 'Save changes' })
    expect(dialog.getByLabelText('QQ invitation link')).toHaveValue(link)
    await user.click(retry)
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(request).toHaveBeenCalledTimes(2)
  })
})
