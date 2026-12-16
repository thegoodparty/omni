import { useState } from 'react'
import type { WebCitation } from '@goodparty_org/contracts'
import { IconButton } from '@styleguide/components/ui/icon-button'
import {
  Popover,
  PopoverBody,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@styleguide/components/ui/popover'
import { GlobeIcon, InfoIcon } from '@styleguide/components/ui/icons'

// Structurally the contracts' WebCitation, declared here because gp-webapp
// reads citations off three different responses and the field is optional on
// all of them.
export type CitationLink = WebCitation

// Sources arrive as an optional list on a response, so a card or a row reads
// them where they exist and shows nothing where they do not.
export const citationsOf = (value: {
  citations?: CitationLink[] | null
}): CitationLink[] => value.citations ?? []

// The site's own icon, from the same public service the styleguide's source
// chip uses. A site with none, or a blocked request, shows a globe.
const SiteIcon = ({ url }: { url: string }): React.JSX.Element => {
  const [failed, setFailed] = useState(false)
  const host = URL.parse(url)?.hostname
  if (failed || !host) {
    return <GlobeIcon aria-hidden className="size-3.5 shrink-0" />
  }
  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${host}&sz=64`}
      alt=""
      aria-hidden
      className="size-3.5 shrink-0 rounded-sm"
      onError={() => setFailed(true)}
    />
  )
}

// The one light source mark on a card or a row: a small muted info button
// that opens the sources behind it. It opens on a click, a tap or the
// keyboard (Enter or Space on the button), never on hover, and each source
// is a chip that links to its page.
export const SourceInfo = ({
  citations,
  className,
  label = 'Sources',
}: {
  citations: CitationLink[]
  className?: string
  label?: string
}): React.JSX.Element | null => {
  if (citations.length === 0) return null

  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghostMuted"
          size="xSmall"
          aria-label={label}
          className={className}
        >
          <InfoIcon aria-hidden />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        variant="dark"
        showArrow
        side="top"
        sideOffset={6}
        collisionPadding={8}
        aria-label={label}
      >
        <PopoverTitle>Sources</PopoverTitle>
        <PopoverBody className="max-h-[calc(var(--radix-popover-content-available-height)-3.5rem)] overflow-y-auto overscroll-contain">
          <ul className="flex flex-wrap gap-1.5">
            {citations.map((citation) => (
              <li key={`${citation.url}-${citation.label}`} className="min-w-0">
                <a
                  href={citation.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 rounded-md bg-components-tooltip-foreground/10 px-2 py-1 font-medium outline-none hover:bg-components-tooltip-foreground/20 hover:no-underline focus-visible:ring-2 focus-visible:ring-components-tooltip-foreground/60"
                >
                  <SiteIcon url={citation.url} />
                  <span className="min-w-0 truncate">{citation.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </PopoverBody>
      </PopoverContent>
    </Popover>
  )
}
