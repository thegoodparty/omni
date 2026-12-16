'use client'

import * as React from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react'

import { useIsMobile } from '@styleguide/hooks/use-mobile'
import {
  Drawer,
  DrawerContent,
  DrawerClose,
  DrawerTitle,
  DrawerTrigger,
} from './drawer'
import { IconButton } from './icon-button'
import { Popover, PopoverAnchor, PopoverContent } from './popover'
import { cn } from '@styleguide/lib/utils'

const CLOSE_DELAY_MS = 150

interface SourceCitationSource {
  organization: string
  organizationLogo?: React.ReactNode
  title: string
  description?: string
  url?: string
}

interface SourceCitationProps {
  organization: string
  /**
   * Logo node to show in the chip and popover. Optional — if omitted and
   * `url` is set, the component renders the source domain's favicon. If
   * neither is provided, the logo slot is left empty.
   */
  organizationLogo?: React.ReactNode
  title: string
  description?: string
  url?: string
  /**
   * Further sources behind the same claim. The chip adds a "+N" count and the
   * card steps through every source with prev and next.
   */
  moreSources?: SourceCitationSource[]
  chipLabel?: string
  internalFooter?: string
  className?: string
}

function deriveDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function sourceInitial(organization: string): string {
  return (organization.trim().charAt(0) || '?').toUpperCase()
}

// Letter fallback shown when there's no website favicon: an internal/no-URL
// source, or a favicon that fails to load. Mirrors the source-pill badge used
// elsewhere (Community Issues, Know Your Opponent).
function SourceInitialBadge({
  initial,
}: {
  initial: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="flex size-full items-center justify-center rounded-sm bg-primary/15 text-[0.625rem] font-bold leading-none text-primary"
    >
      {initial}
    </span>
  )
}

function FaviconImg({
  domain,
  initial,
}: {
  domain: string
  initial: string
}): React.JSX.Element {
  // Google's public favicon service — reliable size + format for any domain.
  // Falls back to the letter badge if the request fails (network/CSP/no icon).
  const [failed, setFailed] = React.useState(false)
  if (failed) return <SourceInitialBadge initial={initial} />
  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${domain}&sz=64`}
      alt=""
      aria-hidden="true"
      className="size-full object-contain"
      onError={() => setFailed(true)}
    />
  )
}

interface ResolvedSource {
  isExternal: boolean
  domain: string
  resolvedChipLabel: string
  resolvedLogo: React.ReactNode
}

function resolveSource({
  organization,
  organizationLogo,
  url,
  chipLabel,
}: SourceCitationSource & { chipLabel?: string }): ResolvedSource {
  const isExternal = Boolean(url)
  const domain = url ? deriveDomain(url) : ''
  return {
    isExternal,
    domain,
    resolvedChipLabel:
      chipLabel ?? (isExternal ? domain : `${organization} internal data`),
    resolvedLogo:
      organizationLogo ??
      (isExternal ? (
        <FaviconImg domain={domain} initial={sourceInitial(organization)} />
      ) : (
        <SourceInitialBadge initial={sourceInitial(organization)} />
      )),
  }
}

interface SourceBodyProps {
  sources: SourceCitationSource[]
  internalFooter: string
}

function SourceBody({
  sources,
  internalFooter,
}: SourceBodyProps): React.JSX.Element | null {
  const [index, setIndex] = React.useState(0)
  const source = sources[index] ?? sources[0]
  if (!source) return null
  const { organization, title, description, url } = source
  const { isExternal, domain, resolvedLogo } = resolveSource(source)
  const count = sources.length
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">
          Source
        </span>
        {count > 1 ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <IconButton
              type="button"
              variant="ghostMuted"
              size="xSmall"
              aria-label="Previous source"
              disabled={index === 0}
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft aria-hidden="true" />
            </IconButton>
            <span className="tabular-nums">
              {index + 1} of {count}
            </span>
            <IconButton
              type="button"
              variant="ghostMuted"
              size="xSmall"
              aria-label="Next source"
              disabled={index === count - 1}
              onClick={() => setIndex((i) => Math.min(count - 1, i + 1))}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {resolvedLogo}
            </span>
            <span>1 source</span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 text-sm text-foreground">
        <span className="flex size-4 shrink-0 items-center justify-center">
          {resolvedLogo}
        </span>
        <span>{organization}</span>
      </div>
      {isExternal && url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-start gap-1 text-base font-semibold text-components-input-active hover:underline"
        >
          <span>{title}</span>
          <ExternalLink className="size-4 shrink-0" aria-hidden="true" />
        </a>
      ) : (
        <p className="text-base font-semibold text-foreground">{title}</p>
      )}
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {isExternal ? domain : internalFooter}
      </p>
    </>
  )
}

const allSources = ({
  organization,
  organizationLogo,
  title,
  description,
  url,
  moreSources = [],
}: SourceCitationProps): SourceCitationSource[] => [
  { organization, organizationLogo, title, description, url },
  ...moreSources,
]

function ChipContent({
  resolved,
  moreCount,
}: {
  resolved: ResolvedSource
  moreCount: number
}): React.JSX.Element {
  return (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center">
        {resolved.resolvedLogo}
      </span>
      <span className="font-medium">{resolved.resolvedChipLabel}</span>
      {moreCount > 0 && (
        <span className="text-muted-foreground">+{moreCount}</span>
      )}
    </>
  )
}

const CHIP_CLASS_BASE =
  'inline-flex items-center gap-1.5 rounded-md border border-base-border bg-base-surface px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] outline-none'

function DesktopSourceCitation(props: SourceCitationProps): React.JSX.Element {
  const {
    internalFooter = 'Internal data — not publicly linkable.',
    className,
  } = props
  const resolved = resolveSource(props)
  const sources = allSources(props)

  const [hovered, setHovered] = React.useState(false)
  const [pinned, setPinned] = React.useState(false)
  const closeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const open = hovered || pinned

  const cancelClose = React.useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])
  const scheduleClose = React.useCallback(() => {
    cancelClose()
    closeTimer.current = setTimeout(() => setHovered(false), CLOSE_DELAY_MS)
  }, [cancelClose])
  React.useEffect(() => () => cancelClose(), [cancelClose])

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setPinned(false)
          setHovered(false)
          cancelClose()
        }
      }}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setPinned((p) => !p)}
          onMouseEnter={() => {
            cancelClose()
            setHovered(true)
          }}
          onMouseLeave={scheduleClose}
          className={cn(CHIP_CLASS_BASE, className)}
        >
          <ChipContent resolved={resolved} moreCount={sources.length - 1} />
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-80 space-y-2 p-4"
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
      >
        <SourceBody sources={sources} internalFooter={internalFooter} />
      </PopoverContent>
    </Popover>
  )
}

function MobileSourceCitation(props: SourceCitationProps): React.JSX.Element {
  const {
    internalFooter = 'Internal data — not publicly linkable.',
    className,
  } = props
  const resolved = resolveSource(props)
  const sources = allSources(props)

  return (
    <Drawer>
      <DrawerTrigger asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          className={cn(CHIP_CLASS_BASE, className)}
        >
          <ChipContent resolved={resolved} moreCount={sources.length - 1} />
        </button>
      </DrawerTrigger>
      <DrawerContent>
        <DrawerTitle className="sr-only">
          Source: {props.organization}
        </DrawerTitle>
        <DrawerClose className="absolute top-4 right-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <X className="size-5" aria-hidden="true" />
          <span className="sr-only">Close</span>
        </DrawerClose>
        <div className="space-y-2 px-4 pt-6 pb-8">
          <SourceBody sources={sources} internalFooter={internalFooter} />
        </div>
      </DrawerContent>
    </Drawer>
  )
}

/**
 * Pass url for a public source; without it the chip reads as internal data. It
 * opens a popover on desktop and a bottom drawer on mobile, so don't wrap it in
 * either. For a claim with several sources, pass the first as the main props
 * and the rest as moreSources: one chip with "+N", not a chip per source.
 *
 * @summary Use to cite the source behind a factual claim, as a small chip beside
 * it that opens the source details. Every factual claim needs one.
 */
function SourceCitation(props: SourceCitationProps): React.JSX.Element {
  const isMobile = useIsMobile()
  return isMobile ? (
    <MobileSourceCitation {...props} />
  ) : (
    <DesktopSourceCitation {...props} />
  )
}

export { SourceCitation, type SourceCitationProps, type SourceCitationSource }
