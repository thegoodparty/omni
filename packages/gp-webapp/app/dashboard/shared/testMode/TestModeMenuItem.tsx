'use client'

import { useState } from 'react'
import { FlaskConicalIcon } from '@styleguide/components/ui/icons'
import { useUser } from '@shared/hooks/useUser'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { TestModeSheet } from './TestModeSheet'

export const TEST_MODE_IMPERSONATION_NOTICE =
  'Test mode is unavailable while impersonating'

// Staff-only sidebar item for Test mode. Gated by a @goodparty.org email
// check so it never surfaces to candidates, and withheld while the session
// is an impersonation because gp-api's TestModeGuard refuses every request
// from one (ENG-11800).
export const TestModeMenuItem = (): React.JSX.Element | null => {
  const [user] = useUser()
  const isImpersonating = useIsImpersonating()
  const [sheetOpen, setSheetOpen] = useState(false)

  if (!user?.email?.toLowerCase().endsWith('@goodparty.org')) return null

  if (isImpersonating) {
    return (
      <div className="mb-1 px-2 py-1.5">
        <button
          type="button"
          disabled
          aria-describedby="test-mode-unavailable"
          className="flex w-full cursor-not-allowed items-center gap-2 text-sm text-muted-foreground opacity-60"
        >
          <FlaskConicalIcon className="size-4 shrink-0" aria-hidden />
          <span>Test mode</span>
        </button>
        <p
          id="test-mode-unavailable"
          className="mt-1 text-xs text-muted-foreground"
        >
          {TEST_MODE_IMPERSONATION_NOTICE}
        </p>
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setSheetOpen(true)}
        className="mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      >
        <FlaskConicalIcon className="size-4 shrink-0" aria-hidden />
        <span>Test mode</span>
      </button>
      <TestModeSheet open={sheetOpen} onOpenChange={setSheetOpen} />
    </>
  )
}
