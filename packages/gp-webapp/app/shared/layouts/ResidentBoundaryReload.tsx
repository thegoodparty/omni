'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { isResidentPath } from '@shared/utils/isResidentPath'

// The root layout picks its scripts and chrome once per document, from the
// path it was served for, and a client navigation keeps that document. A
// script loaded on a non-resident page cannot be unloaded, so crossing between
// a resident page and the rest of the app reloads the new URL as a fresh
// document instead.
const ResidentBoundaryReload = ({ resident }: { resident: boolean }): null => {
  const pathname = usePathname()
  useEffect(() => {
    if (pathname && isResidentPath(pathname) !== resident) {
      window.location.reload()
    }
  }, [pathname, resident])
  return null
}

export default ResidentBoundaryReload
