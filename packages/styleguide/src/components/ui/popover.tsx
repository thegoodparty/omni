'use client'

import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'

import { cn } from '@styleguide/lib/utils'

/**
 * Inside a Drawer, pass container (an element inside the drawer) or the popover
 * won't scroll.
 *
 * @summary Use for a small menu or hint tied to one element. Never a form; use
 * Dialog. For a list of actions, use DropdownMenu.
 */
function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  container,
  variant = 'default',
  showArrow = false,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  /**
   * `dark` is the Tooltip's look (dark, small type) for a hint opened on click.
   * It grows out of its trigger and shrinks back into it.
   */
  variant?: 'default' | 'dark'
  /** Draw an arrow pointing at the trigger. */
  showArrow?: boolean
  // Portal target for the popover's Content. Pass a ref-resolved element
  // when the popover lives inside a vaul Drawer (or other overlay that
  // installs `react-remove-scroll` on <body>) — the default portal target
  // (document.body) is outside the drawer's scroll-allowed scope, so
  // scroll inside a portalled popover silently no-ops. Portalling into an
  // element that's already inside the drawer keeps the popover in scope.
  container?: React.ComponentProps<typeof PopoverPrimitive.Portal>['container']
}) {
  return (
    <PopoverPrimitive.Portal container={container}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'bg-base-surface text-foreground z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-md border border-base-border p-4 shadow-md outline-hidden',
          variant === 'default' &&
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
          variant === 'dark' &&
            'bg-components-tooltip-base text-components-tooltip-foreground w-fit max-w-[min(20rem,calc(100vw-1rem))] border-0 px-3 py-2 text-xs data-[state=open]:animate-grow-from-anchor data-[state=closed]:animate-shrink-to-anchor data-[side=top]:[--anchor-shift-y:4px] data-[side=bottom]:[--anchor-shift-y:-4px] data-[side=left]:[--anchor-shift-x:4px] data-[side=right]:[--anchor-shift-x:-4px] motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none',
          className,
        )}
        {...props}
      >
        {children}
        {showArrow && (
          <PopoverPrimitive.Arrow
            className={
              variant === 'dark'
                ? 'fill-components-tooltip-base'
                : 'fill-base-surface'
            }
          />
        )}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  )
}

/**
 * The title of a `dark` popover: its own segment, with a hairline rule that
 * runs edge to edge under it. Leave it out when the popover is only a line
 * of copy.
 */
function PopoverTitle({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="popover-title"
      className={cn(
        'border-components-tooltip-foreground/15 -mx-3 -mt-2 mb-2 border-b-[0.5px] px-3 py-2 font-medium',
        className,
      )}
      {...props}
    />
  )
}

/**
 * What sits under a PopoverTitle. Its padding gives the content the same room
 * above and below that the title's text has in its own segment.
 */
function PopoverBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="popover-body"
      className={cn('py-1', className)}
      {...props}
    />
  )
}

function PopoverAnchor({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverTitle,
  PopoverBody,
}
