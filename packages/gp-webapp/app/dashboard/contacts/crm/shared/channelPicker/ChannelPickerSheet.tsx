import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { MessageSquareOffIcon } from '@styleguide/components/ui/icons'
import {
  ChevronRightIcon,
  cn,
  DrawerTitle,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import { clientRequest } from 'gpApi/typed-request'
import { useOrganization } from '@shared/organization-picker'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { outreachChannel } from 'app/dashboard/outreach/util/outreachAnalytics'
import {
  OUTREACH_OPTIONS,
  OUTREACH_TYPES,
} from 'app/dashboard/outreach/constants'
import { CHANNEL_META } from 'app/dashboard/outreach/v2/channelMeta'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import {
  formatOutreachCost,
  outreachCostCents,
} from 'app/dashboard/outreach/util/outreachPricing'
import {
  getContactsLabels,
  WIN_NEW_CONTACTS_LABELS,
} from '../../../../shared/contactsLabels'
import { useContactsTable } from '../../ContactsTableProvider'
import { recommendedListDetailQueryOptions } from '../../recommended/recommendedListDetail.query'
import CrmSheet from '../CrmSheet'
import { ALL_SEGMENTS } from '../constants'
import type { ListDetailReachability } from '../contacts-types'
import {
  channelPickerHref,
  type ChannelPickerChannel,
  type ChannelPickerTarget,
} from './channelPickerHref.util'

interface ChannelPickerSheetProps {
  target: ChannelPickerTarget | null
  onClose: () => void
}

// Which list-detail reachability leaf each channel reads. Social has no
// audience and no leaf.
const REACHABILITY_KEY: Record<
  Exclude<ChannelPickerChannel, 'socialMedia'>,
  keyof ListDetailReachability
> = {
  text: 'sms',
  robocall: 'robocall',
  phoneBanking: 'phoneBanking',
  doorKnocking: 'doorKnocking',
}

const CHANNELS: ChannelPickerChannel[] = [
  'text',
  'robocall',
  'phoneBanking',
  'doorKnocking',
  'socialMedia',
]

// The per-contact price the flows charge, from the one source the hub tiles
// and the flows already read. Zero for the volunteer-run channels.
const pricePerContact = (channel: ChannelPickerChannel): number =>
  OUTREACH_OPTIONS.find((option) => option.type === OUTREACH_TYPES[channel])
    ?.cost ?? 0

const costLabel = (reach: number, price: number): string =>
  formatOutreachCost(outreachCostCents(reach, price))

// A recommendation that already matches a saved list travels as that list,
// the same way channelPickerHref links it.
const trackChannelSelected = (
  channel: ChannelPickerChannel,
  target: ChannelPickerTarget,
  isWinContext: boolean,
): void => {
  const listId =
    target.kind === 'list'
      ? target.segment.id
      : target.kind === 'recommended'
        ? target.recommendation.existingFilterId
        : null
  trackEvent(EVENTS.Contacts.OutreachChannelSelected, {
    medium: outreachChannel(channel),
    target: target.kind,
    context: isWinContext ? 'win' : 'serve',
    ...(listId !== null ? { listId } : {}),
    ...(target.kind === 'recommended'
      ? { variant: target.recommendation.variant }
      : {}),
  })
}

// The prototype's "Choose a channel" drawer: the list name and size in the
// header, one row per channel with how many of the list it can reach and
// what that costs. Picking a row links into the hub with that flow named,
// carrying the audience — the hub is the only thing that mounts a flow.
export default function ChannelPickerSheet({
  target,
  onClose,
}: ChannelPickerSheetProps) {
  const orgSlug = useOrganization()?.slug
  const { canUseProFeatures, isWinContext, voterDataUnavailable } =
    useContactsTable()
  const labels = getContactsLabels(isWinContext)
  const { smsCompliance, smsCutoffDate } = useSmsCompliance()
  const smsClosed = smsCompliance === 'closed'
  const smsClosedReason = SMS_CUTOFF_COPY.closedReason(
    smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
  )
  const enabled = target !== null && canUseProFeatures && !voterDataUnavailable

  // Same keys the detail sheets and the list rows use, so a picker opened
  // from a row whose count already resolved renders its reach at once.
  const listDetailQuery = useQuery({
    queryKey: [
      'list-detail',
      orgSlug,
      target?.kind === 'list' ? target.segment.id : ALL_SEGMENTS,
    ],
    queryFn: () =>
      clientRequest(
        'GET /v1/contacts/list-detail',
        target?.kind === 'list' ? { segment: target.segment.id } : {},
      ).then((res) => res.data),
    enabled: enabled && target.kind !== 'recommended',
  })
  const recommendedDetailQuery = useQuery({
    ...recommendedListDetailQueryOptions(
      orgSlug,
      target?.kind === 'recommended'
        ? target.recommendation
        : {
            variant: 'introNeverIded',
            intent: 'introduce',
            filter: {},
            count: 0,
            copy: { title: '', criteriaSummary: '' },
            existingFilterId: null,
          },
    ),
    enabled: enabled && target.kind === 'recommended',
  })
  const detailQuery =
    target?.kind === 'recommended' ? recommendedDetailQuery : listDetailQuery

  // Win names the new contacts an import added next to the voters, the way
  // the list's card does. A recommendation's count carries no split.
  const newContactsCount =
    isWinContext && target?.kind !== 'recommended'
      ? (detailQuery.data?.demographics.newContactsCount ?? 0)
      : 0
  const name =
    target?.kind === 'list'
      ? target.segment.name || 'Untitled list'
      : target?.kind === 'recommended'
        ? target.recommendation.copy.title
        : newContactsCount > 0
          ? WIN_NEW_CONTACTS_LABELS.allContactsTitle
          : labels.allContactsTitle
  const count =
    target?.kind === 'recommended'
      ? target.recommendation.count
      : detailQuery.data?.demographics.people
  const reachability = detailQuery.data?.reachability

  const reachOf = (channel: ChannelPickerChannel): number | null => {
    if (channel === 'socialMedia') return null
    const value = reachability?.[REACHABILITY_KEY[channel]]
    return typeof value === 'number' ? value : null
  }

  // The prototype orders rows by how many of the list each channel reaches;
  // social has no audience and always sits last. Left in channel order until
  // the counts land, so the rows do not reshuffle under the pointer. Once
  // gp-api closes texting, SMS drops below social: it is the one row that
  // goes nowhere.
  const sortedRows = reachability
    ? [...CHANNELS].sort((a, b) => (reachOf(b) ?? -1) - (reachOf(a) ?? -1))
    : CHANNELS
  const rows: ChannelPickerChannel[] = smsClosed
    ? [...sortedRows.filter((channel) => channel !== 'text'), 'text']
    : sortedRows

  return (
    <CrmSheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      header={
        <div className="flex flex-col gap-1">
          <DrawerTitle className="text-base font-semibold">
            Choose a channel
          </DrawerTitle>
          {count === undefined && detailQuery.isLoading ? (
            <Skeleton className="h-5 w-56" />
          ) : (
            <p className="text-sm text-muted-foreground">
              {count === undefined
                ? name
                : newContactsCount > 0
                  ? `${name} · ${WIN_NEW_CONTACTS_LABELS.votersAndNewContacts(count - newContactsCount, newContactsCount)}`
                  : `${name} · ${count.toLocaleString()} voters`}
            </p>
          )}
        </div>
      }
    >
      {target && (
        <div className="flex flex-col gap-3">
          {rows.map((channel) => {
            const meta = CHANNEL_META[OUTREACH_TYPES[channel]]
            // Touch has no hover, so the reason is the subtitle there.
            if (channel === 'text' && smsClosed) {
              return (
                <Tooltip key={channel}>
                  <TooltipTrigger asChild>
                    <div
                      aria-disabled="true"
                      tabIndex={0}
                      className="flex cursor-default items-center gap-3 rounded-2xl border border-border bg-muted px-4 py-3 opacity-70"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-grayscale-200 text-foreground [&>svg]:size-4">
                        <MessageSquareOffIcon aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold">{meta.label}</h3>
                        <span className="block text-xs text-muted-foreground pointer-coarse:hidden">
                          {SMS_CUTOFF_COPY.closedLabel}
                        </span>
                        <span className="hidden text-xs text-muted-foreground pointer-coarse:block">
                          {smsClosedReason}
                        </span>
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>{smsClosedReason}</TooltipContent>
                </Tooltip>
              )
            }
            const reach = reachOf(channel)
            const price = pricePerContact(channel)
            const detail =
              channel === 'socialMedia'
                ? 'Free'
                : detailQuery.isError || (reachability && reach === null)
                  ? 'Unavailable'
                  : reach === null
                    ? 'Counting…'
                    : `${reach.toLocaleString()} reachable · ${
                        price > 0 ? costLabel(reach, price) : 'Free'
                      }`
            return (
              <Link
                key={channel}
                href={channelPickerHref(channel, target)}
                onClick={() =>
                  trackChannelSelected(channel, target, isWinContext)
                }
                className="flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 no-underline shadow-xs transition-colors hover:border-primary/50"
              >
                <span
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full text-foreground [&>svg]:size-4',
                    meta.iconTint,
                  )}
                >
                  {meta.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold">{meta.label}</h3>
                  <span className="block truncate text-xs text-muted-foreground">
                    {detail}
                  </span>
                </span>
                <ChevronRightIcon
                  className="size-5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              </Link>
            )
          })}
        </div>
      )}
    </CrmSheet>
  )
}
