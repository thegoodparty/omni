'use client'

import { useState } from 'react'
import { FlaskConicalIcon } from '@styleguide/components/ui/icons'
import { cn } from '@styleguide/lib/utils'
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

  return (
    <>
      <button
        type="button"
        disabled={isImpersonating}
        aria-describedby={isImpersonating ? 'test-mode-unavailable' : undefined}
        onClick={() => setSheetOpen(true)}
        className={cn(
          'mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground',
          isImpersonating
            ? 'cursor-not-allowed opacity-60'
            : 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        )}
      >
        <FlaskConicalIcon className="size-4 shrink-0" aria-hidden />
        <span>Test mode</span>
      </button>
      {isImpersonating ? (
        <p
          id="test-mode-unavailable"
          className="mb-1 px-2 text-xs text-muted-foreground"
        >
          {TEST_MODE_IMPERSONATION_NOTICE}
        </p>
      ) : (
        <TestModeSheet open={sheetOpen} onOpenChange={setSheetOpen} />
      )}
    </>
  )
}
