'use client'

import { useClerk } from '@clerk/nextjs'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { useUser } from '@shared/hooks/useUser'
import { Button } from '@styleguide/components/ui/button'
import { stopImpersonatingAndReturnToAdmin } from '@shared/user/stopImpersonating'

export default function ImpersonationBanner() {
  const isImpersonating = useIsImpersonating()
  const [user] = useUser()
  const { signOut, session } = useClerk()

  async function handleStopImpersonating() {
    // End only the impersonated (actor) session rather than every session on
    // this Clerk client, so nothing beyond the impersonation itself is
    // revoked on the way back to gp-admin.
    await stopImpersonatingAndReturnToAdmin(() =>
      session ? signOut({ sessionId: session.id }) : signOut(),
    )
  }

  if (!isImpersonating) return null

  return (
    <>
      <div className="bg-white text-black border-b border-gray-200 px-4 py-1 text-center text-sm font-medium">
        You are impersonating <strong>{user?.email ?? 'this user'}</strong>
        <Button
          variant="ghostDestructive"
          size="inline"
          onClick={handleStopImpersonating}
          className="ml-1"
        >
          Stop
        </Button>
      </div>
    </>
  )
}
