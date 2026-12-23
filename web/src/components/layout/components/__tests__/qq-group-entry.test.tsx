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
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { QQGroupEntry } from '../QQGroupEntry'

const group = { name: 'Study group', number: '1000', link: '' }
const link = 'https://qm.qq.com/q/Test_1-X'

describe('QQ group header entry', () => {
  it.each([
    { scenario: 'disabled', value: null },
    { scenario: 'missing contact details', value: { ...group, number: '' } },
    { scenario: 'invalid number', value: { ...group, number: '0100' } },
    {
      scenario: 'invalid link',
      value: { ...group, link: `${link}?next=other` },
    },
    { scenario: 'invalid label', value: { ...group, name: 'X'.repeat(21) } },
  ])('leaves no placeholder when $scenario', ({ value }) => {
    const { container } = render(<QQGroupEntry group={value} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('opens only a protected direct link when there is no number', async () => {
    const user = userEvent.setup()
    render(<QQGroupEntry group={{ ...group, number: '', link }} />)
    const invitation = screen.getByRole('link', { name: group.name })
    await user.tab()
    expect(invitation).toHaveFocus()
    expect(invitation).toHaveAttribute('href', link)
    expect(invitation).toHaveAttribute('target', '_blank')
    expect(invitation).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('uses a compact mobile label and truncates long desktop labels without losing their accessible name', () => {
    const name = '测'.repeat(20)
    render(<QQGroupEntry group={{ ...group, name }} />)
    const button = screen.getByRole('button', { name })
    expect(screen.getByRole('group', { name: 'QQ group' })).toHaveClass(
      'min-w-0',
      'shrink'
    )
    expect(within(button).getByText(name)).toHaveClass(
      'truncate',
      'hidden',
      'sm:inline'
    )
    expect(within(button).getByText('QQ group')).toHaveClass('sm:hidden')
    expect(within(button).getByText('QQ')).toHaveClass('min-[375px]:hidden')
  })

  it('shows a keyboard-accessible number card and copies only the number without a link', async () => {
    const user = userEvent.setup()
    render(<QQGroupEntry group={{ ...group, name: '' }} />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    const trigger = screen.getByRole('button', { name: 'QQ community' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.tab()
    await user.keyboard('{Enter}')
    const card = await screen.findByRole('dialog', { name: 'QQ community' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(card).toHaveClass('max-w-[calc(100vw-2rem)]')
    expect(within(card).getByText(group.number)).toHaveClass('select-all')
    expect(
      within(card).getByText('Search for this group number in QQ.')
    ).toBeVisible()
    await user.click(
      within(card).getByRole('button', { name: 'Copy group number' })
    )
    expect(
      await within(card).findByRole('button', { name: 'Copied' })
    ).toBeVisible()
    expect(await navigator.clipboard.readText()).toBe(group.number)
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
    )
    expect(trigger).toHaveFocus()
  })

  it('keeps the direct link and a separate copy fallback when both fields are set', async () => {
    const user = userEvent.setup()
    render(<QQGroupEntry group={{ ...group, link }} />)
    expect(screen.getByRole('link', { name: group.name })).toHaveAttribute(
      'href',
      link
    )
    await user.click(
      screen.getByRole('button', { name: 'Show QQ group number' })
    )
    const card = await screen.findByRole('dialog', { name: group.name })
    expect(within(card).getByText(group.number)).toBeVisible()
    await user.click(
      within(card).getByRole('button', { name: 'Copy group number' })
    )
    expect(await navigator.clipboard.readText()).toBe(group.number)
  })
})
