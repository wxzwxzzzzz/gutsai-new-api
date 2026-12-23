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
import { createContext, useEffect, useState } from 'react'

// Only the signed-in console provides this context. Public headers can display
// history, but neither read pending versions nor initiate account requests.
export const NotificationInbox = createContext<{
  notices: number
  announcements: number
  review: (showHistory: () => void) => void
} | null>(null)

const DISMISSALS_KEY = 'new-api:announcement-dismissals'

type Dismissals = {
  scope?: string
  versions: string[]
}

// Use a tab-local, login-specific marker, not the session ID itself. No access
// tokens, announcement bodies or read receipts are persisted by the client.
async function restoreDismissals(login: string): Promise<Dismissals> {
  let scope: string | undefined
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(login)
    )
    scope = btoa(String.fromCharCode(...new Uint8Array(digest)))
    const saved = JSON.parse(sessionStorage.getItem(DISMISSALS_KEY) || 'null')
    if (saved?.scope === scope && Array.isArray(saved.versions)) {
      return { scope, versions: saved.versions }
    }
  } catch {
    // Storage and Web Crypto can be unavailable. Keep dismissals in memory.
  }
  return { scope, versions: [] }
}

export function useAnnouncementDismissals(login: string) {
  const [dismissals, setDismissals] = useState<Dismissals | null>(null)
  useEffect(() => {
    let active = true
    void restoreDismissals(login).then((saved) => {
      if (active) setDismissals(saved)
    })
    return () => {
      active = false
    }
  }, [login])

  const dismiss = (versions: string[]) => {
    const next = {
      scope: dismissals?.scope,
      versions: [
        ...new Set([...(dismissals?.versions ?? []), ...versions]),
      ].slice(-101),
    }
    setDismissals(next)
    if (!next.scope) return
    try {
      sessionStorage.setItem(DISMISSALS_KEY, JSON.stringify(next))
    } catch {
      // The current tab still remembers the dismissal.
    }
  }

  return { dismissed: dismissals?.versions, dismiss }
}
