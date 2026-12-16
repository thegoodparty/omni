import { MimeTypes } from 'http-constants-ts'
import { OutreachType, Prisma } from '@/generated/prisma'

export type S2wSendKind =
  | 'panel_wave'
  | 'panel_confirmation'
  | 'poll'
  | 'round_2'
  | 'text'

export const S2W_SEND_KIND_SELECT = {
  managedPanelWaveId: true,
  managedPanelConfirmationForId: true,
  roundOneOutreachId: true,
  outreachType: true,
} satisfies Prisma.OutreachSelect

export type S2wSendKindInput = Prisma.OutreachGetPayload<{
  select: typeof S2W_SEND_KIND_SELECT
}>

// A poll expansion is a poll under a higher sendSeq, so it has no kind of
// its own.
export const s2wSendKind = ({
  managedPanelWaveId,
  managedPanelConfirmationForId,
  roundOneOutreachId,
  outreachType,
}: S2wSendKindInput): S2wSendKind => {
  if (managedPanelWaveId !== null) return 'panel_wave'
  if (managedPanelConfirmationForId !== null) return 'panel_confirmation'
  if (roundOneOutreachId !== null) return 'round_2'
  return outreachType === OutreachType.poll ? 'poll' : 'text'
}

export const usesPanelTemplate = (kind: S2wSendKind): boolean =>
  kind === 'panel_wave' || kind === 'panel_confirmation'

const SERVE_KIND_LABEL: Record<Exclude<S2wSendKind, 'panel_wave'>, string> = {
  panel_confirmation: 'Panel confirmation',
  poll: 'Poll',
  round_2: 'Round 2',
  text: 'Text',
}

// Every name keeps `#<outreachId>`: the orphan-draft note and the runner's
// search look for it. A hand-off row is one send, so a poll expansion shares
// its outreach id with the first send and only `sendSeq` tells the two apart.
export const s2wCampaignName = (
  kind: S2wSendKind,
  outreachId: number,
  sendSeq: number,
  official: string,
): string =>
  kind === 'panel_wave'
    ? `{Serve-Civic Panel} Panel wave #${outreachId} - ${official}`
    : `{Serve} ${SERVE_KIND_LABEL[kind]} #${outreachId}-${sendSeq} - ${official}`

export const s2wCsvFileName = (
  kind: S2wSendKind,
  outreachId: number,
  sendSeq: number,
): string =>
  kind === 'panel_wave'
    ? `outreach-${outreachId}.csv`
    : `outreach-${outreachId}-${sendSeq}.csv`

const MEDIA_EXTENSIONS: Record<string, string> = {
  [MimeTypes.IMAGE_PNG]: 'png',
  [MimeTypes.IMAGE_GIF]: 'gif',
}

export const s2wMediaFileName = (
  outreachId: number,
  sendSeq: number,
  contentType: string,
): string =>
  `outreach-${outreachId}-${sendSeq}.${MEDIA_EXTENSIONS[contentType] ?? 'jpg'}`
