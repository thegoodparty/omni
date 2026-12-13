'use client'

import { useEffect, useState } from 'react'

export type DateTexts = {
  /**
   * Timezone-fixed text. Both the server render and the browser's first pass
   * use it, so the HTML React hydrates is the HTML it rendered.
   */
  stable: string
  /** The same value in the viewer's zone, shown once the page is interactive. */
  local: string
}

/**
 * Renders a value the server cannot format for the viewer — a date in the
 * viewer's timezone, for instance.
 *
 * Formatting one straight into server-rendered markup makes the server's text
 * and the browser's differ, and React answers by throwing the server HTML away
 * and redrawing the page (error 418, ENG-11892). Rendering `stable` on both
 * first passes keeps hydration clean; the effect then shows `local`. A blank
 * `local` keeps `stable` on screen rather than blanking the line.
 *
 * Call sites pass both texts from the formatter pair that owns their display
 * rules (`dayTimeTexts`, `shortDateTexts`, `shortOutreachDateTexts`).
 */
export default function ViewerLocalDate({
  stable,
  local,
}: DateTexts): React.JSX.Element {
  const [swapped, setSwapped] = useState(false)

  useEffect(() => {
    if (local !== stable) setSwapped(true)
  }, [local, stable])

  return <>{swapped && local !== '' ? local : stable}</>
}
