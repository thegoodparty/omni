'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

// Re-renders the server page on an interval, so a resumed send's progress
// shows without a manual reload (ENG-11894).
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter()
  useEffect(() => {
    const id = setInterval(() => router.refresh(), seconds * 1000)
    return () => clearInterval(id)
  }, [router, seconds])
  return null
}
