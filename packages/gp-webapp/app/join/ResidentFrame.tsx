'use client'

import { type ReactNode, useEffect, useState } from 'react'
import {
  ArrowLeftIcon,
  Avatar,
  AvatarFallback,
  AvatarImage,
  GoodPartyOrgLogo,
  IconButton,
  Stepper,
} from '@styleguide'

export type ResidentFrameOffice = {
  officialName: string | null
  officeName: string | null
  officialAvatarUrl: string | null
}

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')

// A phone keyboard shrinks the visual viewport but not the layout one, so a
// bar pinned to the bottom would sit on top of the field being typed into.
// While a field has focus on a touch screen the bar scrolls with the step
// instead (docs/product-design.md §10).
const useTypingOnTouch = (): boolean => {
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    const touch = window.matchMedia('(pointer: coarse)')
    const update = (): void => {
      const active = document.activeElement
      setTyping(
        touch.matches &&
          active instanceof HTMLElement &&
          (active.isContentEditable ||
            /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)),
      )
    }
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [])
  return typing
}

// Every resident screen, from the landing page to the resident's own page,
// sits in this frame so the whole experience reads as the official's: their
// photo, name and office head the screen, and GoodParty is one small
// "Powered by" line in the bottom bar.
export default function ResidentFrame({
  office,
  onBack,
  headerAction,
  step,
  actions,
  children,
}: {
  office: ResidentFrameOffice
  onBack?: () => void
  headerAction?: ReactNode
  step?: { current: number; total: number }
  actions?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const typing = useTypingOnTouch()
  const official = office.officialName ?? 'Your elected official'

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3">
        {onBack && (
          <IconButton
            variant="ghost"
            aria-label="Back"
            onClick={onBack}
            className="-ml-2.5 shrink-0"
            data-testid="resident-back"
          >
            <ArrowLeftIcon />
          </IconButton>
        )}
        <Avatar className="shrink-0">
          {office.officialAvatarUrl && (
            <AvatarImage src={office.officialAvatarUrl} alt={official} />
          )}
          <AvatarFallback>{initialsOf(official)}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-sm font-semibold text-foreground"
            data-testid="resident-official"
          >
            {official}
          </span>
          {office.officeName && (
            <span className="truncate text-sm text-muted-foreground">
              {office.officeName}
            </span>
          )}
        </div>
        {headerAction && <div className="ml-auto shrink-0">{headerAction}</div>}
      </header>

      <main className="mx-auto flex w-full max-w-[480px] flex-1 flex-col gap-5 px-6 pt-8 pb-6">
        {step && <Stepper currentStep={step.current} totalSteps={step.total} />}
        {children}
      </main>

      <div
        className={`${typing ? '' : 'sticky bottom-0'} border-t border-border bg-background`}
        data-testid="resident-bottom-bar"
      >
        <div className="mx-auto flex w-full max-w-[480px] flex-col gap-2 px-6 pt-4 pb-3">
          {actions}
          <p className="flex items-center justify-center gap-1 pt-1 text-xs text-muted-foreground">
            Powered by
            <GoodPartyOrgLogo className="h-3.5 w-4" />
            <span className="font-medium text-foreground">GoodParty.org</span>
          </p>
        </div>
      </div>
    </div>
  )
}
