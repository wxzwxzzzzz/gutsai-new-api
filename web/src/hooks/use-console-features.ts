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
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

const featureConfig = z.object({
  monitor_enabled: z.boolean(),
  qq_group: z
    .object({
      name: z.string(),
      number: z.string(),
      link: z.string(),
    })
    .nullable(),
})

/** Never persist signed-in navigation or share it through the public status cache. */
export function useConsoleFeatures() {
  const userId = useAuthStore((s) => s.auth.user?.id)
  const signedIn = useAuthStore(
    (s) => !!s.auth.accessToken && !!s.auth.session?.sid
  )
  const { data, isError } = useQuery({
    queryKey: ['console-features', userId],
    enabled: !!userId && signedIn,
    queryFn: async ({ signal }) => {
      try {
        const res = await api.get('/api/user/console-features', {
          signal,
          disableDuplicate: true,
          timeout: 15_000,
        })
        return featureConfig.parse(requireServerSuccess(res.data).data)
      } catch (error) {
        if (signal.aborted) throw error
        // Optional navigation must not redirect the current page on HTTP 500.
        return null
      }
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })

  const features = userId && signedIn && !isError ? data : null
  return {
    monitorEnabled: features?.monitor_enabled === true,
    qqGroup: features?.qq_group ?? null,
  }
}
