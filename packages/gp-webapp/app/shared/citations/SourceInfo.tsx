import { useCallback, useEffect, useRef, useState } from 'react'
import type { WebCitation } from '@goodparty_org/contracts'
import { IconButton } from '@styleguide/components/ui/icon-button'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@styleguide/components/ui/popover'
import { ExternalLinkIcon, InfoIcon } from '@styleguide/components/ui/icons'
import { cn } from '@styleguide/lib/utils'

// Structurally the contracts' WebCitation, declared here because gp-webapp
// reads citations off three different responses and the field is optional on
// all of them.
export type CitationLink = WebCitation

// Sources arrive as an optional list on a response, so a card or a row reads
// them where they exist and shows nothing where they do not.
export const citationsOf = (value: {
  citations?: CitationLink[] | null
}): CitationLink[] => value.citations ?? []

// Long enough for the pointer to cross the gap between the icon and the
// popover on its way to a link.
const CLOSE_DELAY_MS = 180

// The one light source mark on a card or a row: a small muted info button
// that opens the sources behind it. Hover opens it, so does a click or a
// tap, and so does the keyboard (Enter or Space on the button); the links
// stay reachable with the pointer and with Tab.
export const SourceInfo = ({
  citations,
  className,
  label = 'Sources',
}: {
  citations: CitationLink[]
  className?: string
  label?: string
}): React.JSX.Element | null => {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const open = hovered || pinned

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])
  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimer.current = setTimeout(() => setHovered(false), CLOSE_DELAY_MS)
  }, [cancelClose])
  useEffect(() => () => cancelClose(), [cancelClose])

  if (citations.length === 0) return null

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setPinned(false)
        setHovered(false)
        cancelClose()
      }}
    >
      <PopoverAnchor asChild>
        <IconButton
          ref={trigger}
          type="button"
          variant="ghostMuted"
          size="xSmall"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn('cursor-help', className)}
          onClick={() => {
            // A hover has it open already; the click keeps it there, and the
            // next one closes it.
            if (pinned) {
              setPinned(false)
              setHovered(false)
              return
            }
            setPinned(true)
          }}
          onMouseEnter={() => {
            cancelClose()
            setHovered(true)
          }}
          onMouseLeave={scheduleClose}
        >
          <InfoIcon aria-hidden />
        </IconButton>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        aria-label={label}
        className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto overscroll-contain p-3"
        onPointerDownOutside={(event) => {
          // The trigger toggles itself; Radix would otherwise close on its
          // press and the click after it would reopen.
          if (trigger.current?.contains(event.target as Node)) {
            event.preventDefault()
          }
        }}
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      >
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <ul className="mt-2 flex flex-col gap-1.5">
          {citations.map((citation) => (
            <li key={`${citation.url}-${citation.label}`}>
              <a
                href={citation.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-start gap-1 text-sm font-semibold text-info-600 hover:underline"
              >
                <span className="min-w-0 break-words">{citation.label}</span>
                <ExternalLinkIcon
                  aria-hidden
                  className="mt-0.5 size-3 shrink-0"
                />
              </a>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
