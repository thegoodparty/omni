'use client'

import { useEffect, useRef, useState } from 'react'
import { useUser } from '@clerk/nextjs'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Button,
  CheckIcon,
} from '@styleguide'
import { createConfetti } from 'app/serve/onboarding/warmWelcome/confetti'
import { prefersReducedMotion } from 'app/serve/onboarding/warmWelcome/Reveal'
import ResidentFrame, { type ResidentFrameOffice } from 'app/join/ResidentFrame'
import { joinPath } from 'app/join/paths'

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')

// The shared link carries `?src=share`, which the join page passes to
// gp-api, so the official can tell neighbors' sign-ups from their own link's.
export const shareUrlFor = (origin: string, officeSlug: string): string =>
  `${origin}${joinPath(officeSlug)}?src=share`

// The confetti the Serve welcome uses, poured once over this screen and
// landing on the bottom bar. Left out under reduced motion, like the card's
// rise.
const useConfettiPour = (
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
): void => {
  useEffect(() => {
    if (prefersReducedMotion()) return
    let destroy: (() => void) | undefined
    let cancelled = false
    void import('matter-js')
      .then((matter) => {
        const canvas = canvasRef.current
        if (cancelled || !canvas) return
        const confetti = createConfetti(matter.default, canvas, () =>
          document.querySelector('[data-testid="resident-bottom-bar"]'),
        )
        confetti?.pour()
        destroy = confetti?.destroy
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      destroy?.()
    }
  }, [canvasRef])
}

// The end of sign-up: the official thanks the resident by name and asks them
// to pass the link on. Nothing here asks anything, so there is no step bar,
// and no header: the official's own photo leads the screen.
export default function ResidentDone({
  officeSlug,
  office,
  onShared,
}: {
  officeSlug: string
  office: ResidentFrameOffice
  onShared: (method: 'share' | 'copy') => void
}): React.JSX.Element {
  const { user } = useUser()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [copied, setCopied] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  useConfettiPour(canvasRef)

  const official = office.officialName ?? 'Your elected official'
  const place = office.place
  const firstName = user?.firstName

  const share = async () => {
    setShareFailed(false)
    const url = shareUrlFor(window.location.origin, officeSlug)
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: place
            ? `Help make ${place} a better place to live`
            : `Get updates from ${official}`,
          url,
        })
        onShared('share')
      } catch {
        // The resident closed the share sheet; nothing to say.
      }
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      onShared('copy')
    } catch {
      setShareFailed(true)
    }
  }

  return (
    <ResidentFrame office={office} header="none" centered>
      <div className="flex flex-col items-center gap-6 text-center">
        <div className="flex flex-col items-center gap-3">
          <div className="relative">
            <Avatar className="size-24">
              {office.officialAvatarUrl && (
                <AvatarImage src={office.officialAvatarUrl} alt={official} />
              )}
              <AvatarFallback>{initialsOf(official)}</AvatarFallback>
            </Avatar>
            <span className="absolute right-0 bottom-0 flex size-7 items-center justify-center rounded-full border-2 border-white bg-success text-success-contrast">
              <CheckIcon className="size-4" />
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-base font-semibold text-foreground">
              {official}
            </span>
            {office.officeName && (
              <span className="text-sm text-muted-foreground">
                {office.officeName}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <h1
            data-setup-step-title
            tabIndex={-1}
            className="text-[32px] leading-[40px] font-semibold text-foreground outline-none"
          >
            {firstName
              ? `Thanks for joining, ${firstName}`
              : 'Thanks for joining'}
          </h1>
          <p className="text-lg leading-7 text-muted-foreground">
            {`Thank you for caring about ${place ?? 'our community'}. I’ll ask for your input about once a month.`}
          </p>
        </div>

        <div
          className="flex w-full flex-col items-center gap-4 rounded-xl bg-brand-blue-50 p-6 [--tw-enter-opacity:0] [--tw-enter-translate-y:16px] motion-safe:animate-[enter_480ms_cubic-bezier(0.2,0.8,0.2,1)_1200ms_both]"
          data-testid="resident-done-share-card"
        >
          <p className="text-base font-semibold text-foreground">
            Help me hear from more voices in our community
          </p>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => void share()}
            data-testid="resident-done-share"
          >
            Share with a neighbor
          </Button>
          {copied && (
            <p role="status" className="text-sm text-muted-foreground">
              Link copied. Paste it anywhere to share.
            </p>
          )}
          {shareFailed && (
            <p role="alert" className="text-sm text-destructive">
              {`We couldn’t copy the link. Share ${shareUrlFor('', officeSlug)} instead.`}
            </p>
          )}
        </div>
      </div>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-10 size-full transition-opacity duration-600 [&.fade]:opacity-0"
      />
    </ResidentFrame>
  )
}
