'use client'

import type { PhoneBankingCreateResponse } from '@goodparty_org/contracts'
import { Alert, AlertDescription, Button, Card } from '@styleguide'
import { DownloadIcon } from '@styleguide/components/ui/icons'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { outreachProduct } from 'app/dashboard/outreach/util/outreachAnalytics'
import { CHANNEL_META } from '../channelMeta'
import { Intro } from '../social/Intro'

// One value for every sheet count: the rendered label carries the count, and
// a CTA that varies with it would split a funnel breakdown by button.
const DOWNLOAD_GATED_CTA = 'Download call sheets'

// An elected official makes the calls themselves, so Serve's body names no
// volunteers.
const DOWNLOAD_BODY = {
  win: (files: string) =>
    `Download the ${files} for your volunteers, then go to the calling page to start making calls and marking outcomes.`,
  serve: (files: string) =>
    `Download the ${files}, then go to the calling page to start making calls and marking outcomes.`,
}

interface DownloadStepProps {
  // The created list. Absent while the candidate cannot have one yet: the
  // gated flow shows this screen as a preview off `pending`, and the download
  // opens the gate instead of a file (design: the download step before Pro).
  response?: PhoneBankingCreateResponse
  pending?: { personCount: number; sheetCount: number }
  audienceLabel: string
  // Which product's event name the download reports under — the flow's own
  // `surface.isServe`, threaded rather than re-derived.
  isServe: boolean
  // Handed the CTA the Pro gate's Flow Started reports.
  onDownloadGated?: (cta: string) => void
}

// The "ready" screen (step 5): replaces the old naming-only download step and
// the separate SuccessScreen. Nothing left to input here — just the summary
// and the download/next-step actions.
export const DownloadStep = ({
  response,
  pending,
  audienceLabel,
  isServe,
  onDownloadGated,
}: DownloadStepProps) => {
  const sheetCount = response?.sheetCount ?? pending?.sheetCount ?? 1
  const personCount = response?.personCount ?? pending?.personCount ?? 0
  const isZip = sheetCount > 1
  const downloadLabel = isZip
    ? `Download ${sheetCount} call sheets (ZIP)`
    : 'Download call sheet (PDF)'
  const href = response
    ? `/dashboard/outreach/phone-banking/print/${response.id}/pdf`
    : null

  const handleDownloadClick = () => {
    if (!response) return
    trackEvent(EVENTS.Outreach.PhoneBanking.SheetDownloaded, {
      product: outreachProduct(isServe),
      listId: response.id,
      contactCount: response.personCount,
    })
  }

  return (
    <div className="space-y-6">
      <Intro
        channel="phoneBanking"
        title={
          isZip ? 'Your call sheets are ready' : 'Your call sheet is ready'
        }
        body={
          isServe
            ? DOWNLOAD_BODY.serve(isZip ? 'PDFs' : 'PDF')
            : DOWNLOAD_BODY.win(isZip ? 'PDFs' : 'PDF')
        }
      />

      {/* hasMore is the server's post-freeze truth; no client arithmetic
          against the audience step's reachableCount here — that figure
          counts the whole saved list, including people already consumed by
          prior batches, so any "frozen from M" comparison lies on a
          continuation batch (same reasoning as SheetCountStep's
          over-capacity copy). */}
      {response?.hasMore && (
        <Alert variant="destructive">
          <AlertDescription>
            More reachable contacts remain in this list. Make another call list
            from this list to call the rest. It picks up where this one left
            off.
          </AlertDescription>
        </Alert>
      )}

      <Card className="gap-3 p-4">
        <div className="flex items-center gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-warning/10 text-warning [&_svg]:size-6">
            {CHANNEL_META.phoneBanking.icon}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {isZip
                ? `${sheetCount} phone banking call sheets`
                : 'Phone banking call sheet'}
            </p>
            <p className="text-sm text-muted-foreground">
              {audienceLabel} · {personCount.toLocaleString()} contacts
              {isZip ? ` split across ${sheetCount} sheets` : ''}
            </p>
          </div>
        </div>
        <div className="border-t border-border pt-3 text-sm text-muted-foreground">
          <p>The PDF includes:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className="list-item!">Your call script</li>
            <li className="list-item!">
              Contacts with name, phone, and status checkboxes
            </li>
            <li className="list-item!">
              Statuses: Answered, No answer, Voicemail left, Wrong number,
              Refused
            </li>
            <li className="list-item!">Support (Y / U / N) and notes column</li>
          </ul>
        </div>
      </Card>

      {href ? (
        <Button
          asChild
          variant="outline"
          className="w-full"
          onClick={handleDownloadClick}
        >
          {/* The PDF/ZIP is built by a route handler (ENG-10918) — a plain
              anchor, same precedent as door-knocking's print link. */}
          <a href={href} target="_blank" rel="noreferrer">
            <DownloadIcon className="size-4" />
            {downloadLabel}
          </a>
        </Button>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => onDownloadGated?.(DOWNLOAD_GATED_CTA)}
        >
          <DownloadIcon className="size-4" />
          {downloadLabel}
        </Button>
      )}
    </div>
  )
}
