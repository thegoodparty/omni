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
  // The town the office serves, for copy that names it.
  place?: string | null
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

// The official's photo carries a small GoodParty heart, so the one mark that
// says who sends this sits with the person, not over the page.
const OfficialAvatar = ({
  office,
  official,
  slim,
}: {
  office: ResidentFrameOffice
  official: string
  slim: boolean
}): React.JSX.Element => (
  <div
    className={`relative shrink-0 rounded-full ${slim ? '' : 'bg-white p-0.5'}`}
  >
    <Avatar size={slim ? 'medium' : 'xLarge'}>
      {office.officialAvatarUrl && (
        <AvatarImage src={office.officialAvatarUrl} alt={official} />
      )}
      <AvatarFallback>{initialsOf(official)}</AvatarFallback>
    </Avatar>
    <span
      className={`absolute -right-1 -bottom-1 flex items-center justify-center rounded-full bg-white shadow-sm ${slim ? 'size-[18px]' : 'size-[26px]'}`}
    >
      <GoodPartyOrgLogo className={slim ? 'h-2.5 w-3' : 'h-3.5 w-4'} />
    </span>
  </div>
)

// Every resident screen, from the landing page to the resident's own page,
// sits in this frame so the whole experience reads as the official's: their
// photo, name and office head the screen, and GoodParty is one small
// "Powered by" line in the bottom bar. The first screen gets the full band;
// the steps after it a slim one, so the form sits higher; the thank-you
// screen none, so the official's own photo leads it.
export default function ResidentFrame({
  office,
  header = 'full',
  onBack,
  headerAction,
  step,
  actions,
  centered = false,
  children,
}: {
  office: ResidentFrameOffice
  header?: 'full' | 'slim' | 'none'
  onBack?: () => void
  headerAction?: ReactNode
  step?: { current: number; total: number }
  actions?: ReactNode
  centered?: boolean
  children: ReactNode
}): React.JSX.Element {
  const typing = useTypingOnTouch()
  const official = office.officialName ?? 'Your elected official'
  const slim = header === 'slim'

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      {header !== 'none' && (
        <header
          className={`flex flex-wrap items-center gap-3 bg-linear-138 from-blue-100 from-25% to-brand-waxflower-50 px-6 ${slim ? 'py-3' : 'py-4'}`}
        >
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
          <OfficialAvatar office={office} official={official} slim={slim} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span
              className={`truncate font-semibold text-foreground ${slim ? 'text-sm' : 'text-base'}`}
              data-testid="resident-official"
            >
              {official}
            </span>
            {!slim && office.officeName && (
              <span className="truncate text-sm text-muted-foreground">
                {office.officeName}
              </span>
            )}
          </div>
          {headerAction && (
            <div className="ml-auto shrink-0">{headerAction}</div>
          )}
        </header>
      )}

      <main
        className={`mx-auto flex w-full max-w-[480px] flex-1 flex-col gap-5 px-6 pt-8 pb-6 ${centered ? 'justify-center' : ''}`}
      >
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
