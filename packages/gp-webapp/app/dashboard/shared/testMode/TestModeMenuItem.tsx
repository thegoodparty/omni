'use client'

import { useState } from 'react'
import { FlaskConicalIcon } from '@styleguide/components/ui/icons'
import { useUser } from '@shared/hooks/useUser'
import { TestModeSheet } from './TestModeSheet'
import { useTestModeAccess } from './useTestMode'

// Staff-only sidebar item for Test mode. gp-api decides who may use it
// (GET /v1/test-mode/access runs TestModeGuard's check), so the item never
// renders for a session the API would refuse, such as an impersonation. The
// email check only narrows: it keeps candidates from sending the access read
// at all, and keeps @test.goodparty.org accounts out of the item.
export const TestModeMenuItem = (): React.JSX.Element | null => {
  const [user] = useUser()
  const [sheetOpen, setSheetOpen] = useState(false)
  const isStaffEmail = Boolean(
    user?.email?.toLowerCase().endsWith('@goodparty.org'),
  )
  const access = useTestModeAccess({ enabled: isStaffEmail })

  if (!isStaffEmail || !access.data?.allowed) return null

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
