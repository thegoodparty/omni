'use client'

import { useEffect } from 'react'
import { useClerk } from '@clerk/nextjs'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { reportClientInterruption } from '@shared/observability/reportClientError'
import { setImpersonating } from 'helpers/analyticsHelper'

// Clerk ends an impersonation session after 10 minutes without a session touch,
// and only a touch or a token refresh resets that clock. A staff member who
// stops clicking mid call, or whose tab is backgrounded so it stops refreshing
// tokens, loses the login they are about to show on screen. Four minutes keeps
// it warm even when the browser throttles a background timer.
const TOUCH_INTERVAL_MS = 4 * 60 * 1000

export function ImpersonatingTracker() {
  const isImpersonating = useIsImpersonating()
  const { session } = useClerk()

  useEffect(() => {
    setImpersonating(isImpersonating)
  }, [isImpersonating])

  useEffect(() => {
    if (!isImpersonating || !session) return

    const touch = () => {
      session.touch().catch((error) => {
        // A touch on a session that already ended rejects. That is the state
        // this guards against, not a defect to page on.
        reportClientInterruption('impersonation session touch failed', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }

    const interval = setInterval(touch, TOUCH_INTERVAL_MS)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') touch()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', touch)

    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', touch)
    }
  }, [isImpersonating, session])

  return null
}
