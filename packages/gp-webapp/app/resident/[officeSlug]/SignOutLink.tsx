'use client'

import { useClerk } from '@clerk/nextjs'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { Button } from '@styleguide'

// The resident shell's one control. Clerk's signOut alone would leave this
// tab's React Query cache holding the departed account's org list, so the cache
// is cleared first, matching the dashboard's own sign-out.
export default function SignOutLink(): React.JSX.Element {
  const { signOut } = useClerk()
  const queryClient = useQueryClient()
  const router = useRouter()

  const handleSignOut = async () => {
    queryClient.clear()
    try {
      await signOut({ redirectUrl: '/' })
    } catch {
      router.push('/')
    }
  }

  return (
    <Button variant="ghost" size="small" onClick={handleSignOut}>
      Sign out
    </Button>
  )
}
