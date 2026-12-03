import * as React from 'react'

import { cn } from '@styleguide/lib/utils'

interface PhoneFrameProps extends React.ComponentProps<'div'> {
  // Pinned above the scrolling screen, under the status bar: a mail client's
  // or a messages app's top bar.
  header?: React.ReactNode
  // Pinned under the scrolling screen: a composer or a reply bar.
  footer?: React.ReactNode
  statusBar?: boolean
}

/**
 * A light, schematic phone at the 375 by 812 shape: a thin outline, the
 * status bar, then whatever it frames, which scrolls inside the screen while
 * `header` and `footer` stay put. The screen is muted grey by default, so
 * white content reads as its own layer on any page; a tint passed through
 * `style` replaces it and runs from the status bar down.
 *
 * @summary Use to show any screen or content as it sits on a phone, with an
 * optional header and footer. For a text message in a messages app, use
 * PhoneMessagePreview.
 */
function PhoneFrame({
  header,
  footer,
  statusBar = true,
  className,
  children,
  ...props
}: PhoneFrameProps) {
  return (
    <div
      data-slot="phone-frame"
      className={cn(
        'relative mx-auto flex aspect-[375/812] w-full max-w-[340px] flex-col overflow-hidden rounded-4xl border-2 border-muted-foreground/40 bg-muted',
        className,
      )}
      {...props}
    >
      {statusBar && (
        <div
          aria-hidden
          data-slot="phone-frame-status-bar"
          className="grid shrink-0 grid-cols-3 items-center px-5 pt-3 pb-1"
        >
          <span className="text-xs font-semibold text-muted-foreground">
            9:41
          </span>
          <span className="mx-auto h-5 w-20 rounded-full bg-muted-foreground/30" />
          <span className="flex items-center justify-end gap-1.5">
            <span className="flex items-end gap-px">
              <span className="h-1 w-[3px] rounded-xs bg-muted-foreground/50" />
              <span className="h-1.5 w-[3px] rounded-xs bg-muted-foreground/50" />
              <span className="h-2 w-[3px] rounded-xs bg-muted-foreground/50" />
              <span className="h-2.5 w-[3px] rounded-xs bg-muted-foreground/50" />
            </span>
            <span className="flex items-center">
              <span className="flex h-2.5 w-5 items-center rounded-sm border border-muted-foreground/50 p-px">
                <span className="h-full w-3/4 rounded-xs bg-muted-foreground/50" />
              </span>
              <span className="h-1 w-px bg-muted-foreground/50" />
            </span>
          </span>
        </div>
      )}
      {header && (
        <div data-slot="phone-frame-header" className="shrink-0">
          {header}
        </div>
      )}
      <div
        data-slot="phone-frame-screen"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        {children}
      </div>
      {footer && (
        <div data-slot="phone-frame-footer" className="shrink-0">
          {footer}
        </div>
      )}
    </div>
  )
}

export { PhoneFrame }
export type { PhoneFrameProps }
