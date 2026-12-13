'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, MutableRefObject, ReactNode, Ref } from 'react'
import {
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
} from '@styleguide'
import { StepFooterSlotContext } from 'app/dashboard/shared/StepFooter'

// Modern hairline-on-scroll affordance: the header's bottom border and the
// footer's top border appear only when there is content in the scroll
// direction they are masking. Matches iOS large-title nav, macOS Safari,
// Linear, Notion. When everything fits, the sheet reads as one clean surface.
const useScrollAffordance = () => {
  const ref = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState({
    hasContentAbove: false,
    hasContentBelow: false,
  })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const compute = () => {
      const { scrollTop, scrollHeight, clientHeight } = el
      setState({
        // 1px slop for sub-pixel scroll positions.
        hasContentAbove: scrollTop > 1,
        hasContentBelow: scrollTop + clientHeight < scrollHeight - 1,
      })
    }
    compute()
    el.addEventListener('scroll', compute, { passive: true })
    // Content resizes without the container resizing (a section expanding,
    // an image loading), so watch the inner column too.
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', compute)
      ro.disconnect()
    }
  }, [])

  return { ref, ...state }
}

interface OutreachSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  header: ReactNode
  // Success screens replace the header entirely (per the prototype): the
  // visible bar and border go away, but `header` still renders sr-only so
  // the drawer keeps an accessible title.
  headerless?: boolean
  // Suppress the sheet's absolute corner X. The flow shell renders its own
  // Exit control inside the header row, so the corner X would be a second
  // way to do the same thing — and its 64px mobile top-padding reserve
  // stops being needed once the corner is bare.
  hideClose?: boolean
  footer?: ReactNode
  children: ReactNode
  bodyRef?: Ref<HTMLDivElement>
  // Skip the slide-up on open. For a flow that hands off to a full-screen
  // surface of its own and comes back — door knocking's drawing surface —
  // the sheet is not arriving, it is resuming, and sliding it up the whole
  // viewport says otherwise. The motion for that transition belongs to the
  // surface being opened, not to the sheet getting out of its way.
  instant?: boolean
  // A 1120px column for content wider than a flow step (the plan comparison
  // table) instead of the flows' 608px.
  wide?: boolean
  // Runs before Escape dismisses the sheet; preventDefault keeps it open.
  onEscapeKeyDown?: (event: KeyboardEvent) => void
}

// The outreach flow sheet: FULL SCREEN (prototype `drawerShell` full mode —
// inset 0, no rounded top, no top border, no drag handle), with a 608px
// centered content column repeated in the header, body, and footer. The
// details drawer (ListDetailsSheetShell) deliberately keeps the inset
// bottom-sheet anatomy — only flows go full screen.
export const OutreachSheet = ({
  open,
  onOpenChange,
  header,
  headerless = false,
  hideClose = false,
  footer,
  children,
  bodyRef,
  instant = false,
  wide = false,
  onEscapeKeyDown,
}: OutreachSheetProps) => {
  const column = wide ? 'max-w-[1120px]' : 'max-w-[608px]'
  const {
    ref: scrollRef,
    hasContentAbove,
    hasContentBelow,
  } = useScrollAffordance()
  // The Pro gate's steps hand their buttons to this bar through StepFooter
  // (design: renderSgModal's pinned footerRow); the flow shell's own
  // `footer` is null while the gate is open, so the two never coexist.
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null)

  // Callers pass their own ref for other reasons (measurements, focus); this
  // callback ref forwards the node to both the affordance hook and the caller.
  const mergedBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node
      if (!bodyRef) return
      if (typeof bodyRef === 'function') bodyRef(node)
      else (bodyRef as MutableRefObject<HTMLDivElement | null>).current = node
    },
    [bodyRef, scrollRef],
  )

  return (
    <StepFooterSlotContext.Provider value={footerSlot}>
      {/* handleOnly keeps vaul's swipe-to-dismiss off the content: this sheet
        has no drag handle, and on a phone a tap on the pay step's Complete
        Purchase that drifted downward read as a swipe, which closed the sheet
        and opened the discard confirm over the purchase (2026-10-06). Exit
        and Escape still close through onOpenChange. */}
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        direction="bottom"
        handleOnly
      >
        <DrawerContent
          // DrawerBody wraps its children in the drawer's own column, 608px
          // by default and at most 1024px on its scale, so a wide sheet sets
          // that column to 1120px itself.
          {...(wide && {
            fullWidth: true,
            style: {
              '--drawer-content-width': '70rem',
            } as CSSProperties,
          })}
          className={cn(
            'h-dvh w-full data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:max-h-dvh data-[vaul-drawer-direction=bottom]:rounded-t-none data-[vaul-drawer-direction=bottom]:border-t-0',
            instant && '[&[data-state=open]]:animate-none',
          )}
          closeClassName={
            hideClose
              ? 'hidden'
              : cn(
                  'top-4 right-4 z-30 size-10 rounded-full',
                  wide
                    ? 'lg:right-[max(1.5rem,calc((100%-1120px)/2))]'
                    : 'lg:right-[max(1.5rem,calc((100%-608px)/2))]',
                )
          }
          // Never dismiss on outside interactions: clicking inside the discard
          // confirm counts as "outside" this content, and Radix re-delivers that
          // pointerdown to this layer AFTER the confirm closes — un-prevented,
          // that deferred dismiss re-opened the confirm forever ("Keep editing"
          // could never close it). Close/Escape still dismiss through
          // onOpenChange, where the flow shell runs its dirty-close confirm.
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={onEscapeKeyDown}
        >
          <DrawerHeader
            // The flow shell renders its own Exit button inside the header
            // content — suppress DrawerHeader's built-in close so the header
            // doesn't render two.
            hideClose
            className={cn(
              headerless
                ? 'sr-only'
                : hideClose
                  ? 'shrink-0 gap-0 px-6 pt-6 pb-5'
                  : 'shrink-0 gap-0 px-6 pt-16 pb-5 lg:pt-6',
              !headerless && hasContentAbove && 'border-b border-border',
            )}
          >
            <div className={cn('mx-auto w-full', column)}>{header}</div>
          </DrawerHeader>
          {/* The body is a flex column all the way down — DrawerBody's own
            column div included, via the child selector — so a step that wants
            its footer pinned (the Pro gate's wizard steps) can stretch to the
            sheet. Every other step just stacks at the top as before. */}
          <DrawerBody
            ref={mergedBodyRef}
            className="flex flex-col px-6 py-5 [&>div]:flex [&>div]:flex-1 [&>div]:flex-col"
          >
            <div className={cn('mx-auto flex w-full flex-1 flex-col', column)}>
              {children}
            </div>
          </DrawerBody>
          {/* Hidden until a StepFooter has portaled into it. */}
          <div
            className={cn(
              'shrink-0 bg-background px-6 py-3 has-[>div:empty]:hidden',
              hasContentBelow && 'border-t border-border',
            )}
          >
            <div ref={setFooterSlot} className={cn('mx-auto w-full', column)} />
          </div>
          {footer && (
            <DrawerFooter
              className={cn(
                'shrink-0 bg-background px-6 py-4',
                hasContentBelow && 'border-t border-border',
              )}
            >
              <div className={cn('mx-auto flex w-full flex-col gap-2', column)}>
                {footer}
              </div>
            </DrawerFooter>
          )}
        </DrawerContent>
      </Drawer>
    </StepFooterSlotContext.Provider>
  )
}
