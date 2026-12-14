'use client'

import { useClerk } from '@clerk/nextjs'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { useUser } from '@shared/hooks/useUser'
import { BanIcon } from '@styleguide/components/ui/icons'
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
      <div className="bg-amber-400 text-black px-4 py-2 text-center text-xs font-medium flex flex-col items-center gap-2">
        <span>
          You are impersonating <strong>{user?.email ?? 'this user'}</strong>
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="destructive"
            size="small"
            onClick={handleStopImpersonating}
          >
            <BanIcon />
            Stop Impersonating
          </Button>
        </div>
      </div>
    </>
  )
}
