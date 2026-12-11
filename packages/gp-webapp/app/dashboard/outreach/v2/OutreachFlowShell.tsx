'use client'

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DrawerTitle,
  Stepper,
} from '@styleguide'
import { OutreachSheet } from './OutreachSheet'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachChannel,
  type OutreachFlowSource,
} from 'app/dashboard/outreach/util/outreachAnalytics'

export interface FlowShellCta {
  label: string
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  // Optional plain companion action rendered left of the primary (the
  // design's interstitial footer: "Later" beside "Start verification").
  secondary?: {
    label: string
    onClick: () => void
    disabled?: boolean
    // `ghost` is the interstitial's dismissal. `outline` is for a pair where
    // BOTH buttons commit and the primary only claims which move is expected
    // — the door-knocking confirm step's "Save and exit" beside "Save and
    // draw another". A filled `secondary` would weight the two equally and
    // make leading with one of them say nothing.
    variant?: 'ghost' | 'outline'
  }
}

interface OutreachFlowShellProps {
  open: boolean
  onClose: () => void
  title: string
  // Left header slot — the flow's identity label (e.g. a channel badge or a
  // custom overline). Optional so callers can adopt it incrementally; when
  // omitted the header's left half is empty and the Exit button sits alone
  // on the right.
  headerBadge?: ReactNode
  // 1-based; totalSteps 0 marks the success screen: the stepper hides and
  // the whole visible header is replaced (per the prototype), keeping only
  // the sr-only accessible title.
  currentStep: number
  totalSteps: number
  onBack?: () => void
  // Back on a first step leaves the flow, through the same unsaved-work
  // confirm as Close, instead of calling onBack.
  backExits?: boolean
  // Shell-owned, step-keyed footer CTA; null renders no footer (e.g. the
  // purpose step, where selecting a card advances the flow). Back on its
  // own also renders the footer, so a step with only a Back stays reachable.
  cta: FlowShellCta | null
  // The gate banner (milestone 2), rendered above the CTA row inside the
  // footer. A banner with no cta and no onBack still renders the footer —
  // it is the only thing in it.
  banner?: ReactNode
  // Which channel wizard this is, carried as a property on the stage events
  // so per-channel drop-off is a filter rather than one event family per
  // channel. Omitting it fires nothing, so adopting stage tracking stays
  // opt-in per flow.
  channel?: 'sms' | 'robocall' | 'social' | 'phone-bank' | 'door' | 'poll'
  // Where the flow was opened from, carried on every stage event.
  source?: OutreachFlowSource
  // Whether this attempt started behind the Pro wall (`useLockedAtOpen`).
  // Null while the gate is still resolving: stage events are held until it
  // answers, so none reports a guess. Omitted by flows with no Pro wall.
  locked?: boolean | null
  // The current stage's stable id, or null to fire nothing. Callers pass null
  // for the compliance-gate sub-flow and the success screen: both borrow this
  // chrome but are not stages of the channel funnel, and tracking them here
  // would merge two funnels into one series.
  trackedStep?: string | null
  // Carried as `mode` on the stage events, for a step reused by more than one
  // flow variant.
  trackedMode?: string
  // True once the flow has reached its terminal state (campaign scheduled,
  // post saved, payment settled). Settling is the last stage completing, and
  // that stage is the one that converts, so it must be recorded whether or not
  // the caller also drops `trackedStep` at the same moment: SMS and social do
  // because they swap in a success screen, robocall does not.
  settled?: boolean
  // Any user input diverging from the initial state: closing asks "Discard
  // changes?"; a pristine (or completed) flow closes silently.
  dirty: boolean
  // Skip the sheet's slide-up on open — see `OutreachSheet`.
  instant?: boolean
  // See `OutreachSheet`: lets a surface the flow opened over itself take
  // Escape before the flow does.
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  children: ReactNode
}

// The generalized channel-flow chrome (phase 1 TDD): OutreachSheet anatomy +
// sticky header with a badge/overline on the left and an Exit control on the
// right (the sheet's own corner X is suppressed so there is one close), the
// bar Stepper below, Back moved into the footer beside the primary, flat
// client flow state owned by the flow component, dirty-close confirm, fresh
// state on reopen. Step bodies stay dumb value/onChange components.
export const OutreachFlowShell = ({
  open,
  onClose,
  title,
  headerBadge,
  currentStep,
  totalSteps,
  onBack,
  backExits = false,
  cta,
  banner,
  channel,
  source,
  locked,
  trackedStep = null,
  trackedMode,
  settled = false,
  dirty,
  instant = false,
  onEscapeKeyDown,
  children,
}: OutreachFlowShellProps) => {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  // Multi-step flow: reset scroll to the top of the sheet's own scrollable
  // body (not window) on every step change (app/dashboard/CLAUDE.md
  // Navigation convention).
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [currentStep])

  // Stage drop-off. Held in a ref rather than state so recording the previous
  // stage never costs a render, and reset on close so reopening the flow is a
  // fresh funnel rather than a Back from wherever the last one stopped.
  const lastStage = useRef<{
    step: number
    id: string
    mode?: string
  } | null>(null)
  useEffect(() => {
    if (!open) {
      lastStage.current = null
      return
    }
    if (!channel || locked === null) return
    const previous = lastStage.current
    const attribution = {
      ...(source ? { source } : {}),
      ...(locked !== undefined ? { locked } : {}),
    }

    // Settling ends the funnel, so the stage we were on is the one that
    // completed. Checked before trackedStep so the caller's success-screen
    // convention cannot change what gets recorded, and clearing the ref keeps
    // a later render from counting the same stage twice. A flow that opens
    // already settled has no previous stage and so completes nothing.
    if (settled) {
      if (previous) {
        trackEvent(EVENTS.Outreach.Flow.StepCompleted, {
          channel,
          medium: outreachChannel(channel),
          step: previous.id,
          ...(previous.mode ? { mode: previous.mode } : {}),
          ...attribution,
        })
        lastStage.current = null
      }
      return
    }

    // Left the tracked stages without settling — the gate sub-flow borrows this
    // chrome mid-flow, so the stage keeps its place and completes nothing.
    if (trackedStep === null) return

    if (previous && currentStep > previous.step) {
      trackEvent(EVENTS.Outreach.Flow.StepCompleted, {
        channel,
        medium: outreachChannel(channel),
        step: previous.id,
        ...(previous.mode ? { mode: previous.mode } : {}),
        ...attribution,
      })
    }
    lastStage.current = {
      step: currentStep,
      id: trackedStep,
      mode: trackedMode,
    }
    trackEvent(EVENTS.Outreach.Flow.StepViewed, {
      channel,
      medium: outreachChannel(channel),
      step: trackedStep,
      ...(trackedMode ? { mode: trackedMode } : {}),
      ...attribution,
    })
  }, [
    open,
    channel,
    trackedStep,
    trackedMode,
    currentStep,
    settled,
    source,
    locked,
  ])

  const requestClose = (nextOpen: boolean) => {
    if (nextOpen) return
    // Outside-interaction dismissal is prevented at the sheet
    // (OutreachSheet's onInteractOutside), so this only sees Close /
    // Escape / drag. Still ignore any dismiss while the confirm is up —
    // reopening it from under itself is never right.
    if (confirmOpen) return
    if (dirty) {
      setConfirmOpen(true)
      return
    }
    onClose()
  }

  // A React element is truthy even when it renders null, so `Boolean(banner)`
  // can't distinguish a gated GateBanner from an ungated one on its own —
  // the caller must pass `banner={state.requirement ? <GateBanner ... /> :
  // undefined}` (see GateBanner.tsx) rather than relying on this to hide an
  // empty footer for them.
  const showFooter = cta !== null || Boolean(onBack) || Boolean(banner)

  return (
    <>
      <OutreachSheet
        open={open}
        instant={instant}
        onOpenChange={requestClose}
        onEscapeKeyDown={onEscapeKeyDown}
        bodyRef={bodyRef}
        headerless={totalSteps === 0}
        hideClose
        header={
          <>
            {/* DrawerTitle stays sr-only for the drawer's accessible
                name — the visible overline/exit and the bars are the
                Stepper's job now (chunky bars + overline slot + Exit
                button all rendered by the styleguide component). */}
            <DrawerTitle className="sr-only">{title}</DrawerTitle>
            {totalSteps > 0 && (
              <Stepper
                variant="bar"
                currentStep={currentStep}
                totalSteps={totalSteps}
                overline={headerBadge}
                onExit={() => requestClose(false)}
              />
            )}
          </>
        }
        footer={
          showFooter ? (
            <>
              {banner}
              {(cta || onBack) && (
                // Prototype footer: row-reverse with the primary on the
                // right and Back on the left. Both stay on one row at every
                // width; do not stack on mobile.
                <div
                  className={`flex w-full flex-row-reverse items-center gap-3 ${
                    onBack ? 'justify-between' : ''
                  }`}
                >
                  {cta && (
                    <Button
                      type="button"
                      size="large"
                      className="min-w-0 flex-1 lg:min-w-[240px] lg:flex-none"
                      onClick={cta.onClick}
                      disabled={cta.disabled}
                      loading={cta.loading}
                    >
                      {cta.label}
                    </Button>
                  )}
                  {cta?.secondary && (
                    <Button
                      type="button"
                      size="large"
                      variant={cta.secondary.variant ?? 'ghost'}
                      className="min-w-0 flex-1 lg:min-w-[240px] lg:flex-none"
                      disabled={cta.secondary.disabled}
                      onClick={cta.secondary.onClick}
                    >
                      {cta.secondary.label}
                    </Button>
                  )}
                  {onBack && (
                    <Button
                      type="button"
                      size="large"
                      variant="ghost"
                      aria-label="Back"
                      className="shrink-0 lg:min-w-[140px]"
                      onClick={backExits ? () => requestClose(false) : onBack}
                    >
                      Back
                    </Button>
                  )}
                </div>
              )}
            </>
          ) : undefined
        }
      >
        {children}
      </OutreachSheet>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your draft and selections will be lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false)
                onClose()
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
