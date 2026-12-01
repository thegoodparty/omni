'use client'

import { useState } from 'react'
import { FlaskConicalIcon } from '@styleguide/components/ui/icons'
import { useUser } from '@shared/hooks/useUser'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { TestModeSheet } from './TestModeSheet'

// Staff-only sidebar item for Test mode. Gated by a @goodparty.org email
// check so it never surfaces to candidates, and hidden while the session is
// an impersonation: the email on screen is then the impersonated account's,
// and gp-api's TestModeGuard refuses every request from one (ENG-11800).
export const TestModeMenuItem = (): React.JSX.Element | null => {
  const [user] = useUser()
  const isImpersonating = useIsImpersonating()
  const [sheetOpen, setSheetOpen] = useState(false)

  if (isImpersonating) return null
  if (!user?.email?.toLowerCase().endsWith('@goodparty.org')) return null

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
