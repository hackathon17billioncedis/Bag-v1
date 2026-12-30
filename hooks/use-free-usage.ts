'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiUrl } from '@/lib/client-config'

export type FreeUsage = {
  scope: 'user' | 'guest'
  enabled: boolean
  period: 'day' | 'hour'
  limit: number
  used: number
  remaining: number
  resetsAt: string
  models: string[]
  storageAvailable: boolean
}

/** Free-tier usage pill state + refresh (extracted from app/page.tsx). */
export function useFreeUsage(isGuest: boolean, guestToken: string, refreshKey: unknown) {
  const [freeUsage, setFreeUsage] = useState<FreeUsage | null>(null)

  const refreshFreeUsage = useCallback(async () => {
    try {
      const headers: Record<string, string> = {}
      if (isGuest && guestToken) headers.Authorization = `Bearer ${guestToken}`
      const response = await fetch(apiUrl('/api/free-usage'), { headers, cache: 'no-store' })
      if (!response.ok) {
        setFreeUsage(null)
        return
      }
      setFreeUsage(await response.json() as FreeUsage)
    } catch {
      // Keep the last known usage if the lookup fails.
    }
  }, [isGuest, guestToken])

  useEffect(() => { void refreshFreeUsage() }, [refreshFreeUsage, refreshKey])

  return { freeUsage, setFreeUsage, refreshFreeUsage }
}
