import { ConflictException } from '@nestjs/common'
import {
  Outreach,
  OutreachStatus,
  OutreachType,
  Prisma,
  type PrismaClient,
} from '../../generated/prisma'

// A text holds its card's key from its unpaid draft on, so these read as the
// proposal not sent yet. Win's build-mode `draft` has not been paid for
// either, and a text that was canceled, failed or denied never went out, so
// the card has to read unsent and let them start it again.
export const UNSENT_PROPOSAL_STATUSES: OutreachStatus[] = [
  OutreachStatus.pending_payment,
  OutreachStatus.draft,
  OutreachStatus.canceled,
  OutreachStatus.failed,
  OutreachStatus.denied,
]

export type ProposalKeyHolder = Pick<
  Outreach,
  'organizationSlug' | 'outreachType' | 'status'
>

// Another org's key, or another channel's, is not this proposal's text.
// This org's text past checkout is the proposal already sent.
export const proposalHolderRefusal = (
  holder: ProposalKeyHolder,
  organizationSlug: string,
  outreachType: OutreachType,
): ConflictException | null =>
  holder.organizationSlug !== organizationSlug ||
  holder.outreachType !== outreachType
    ? new ConflictException('Proposal key is already in use')
    : !UNSENT_PROPOSAL_STATUSES.some((status) => status === holder.status)
      ? new ConflictException('This proposal has already been sent')
      : null

/**
 * A text draft from a chat card carries the card's key. Going back from
 * review or abandoning checkout leaves an unpaid draft holding it, and
 * re-entering makes a fresh draft, so the key moves to the new one. Once a
 * draft under the key is paid for, the proposal has been sent.
 *
 * `create` writes the row with the key in its INSERT; `load` reads back the
 * unpaid draft that won a race on the unique index, in the caller's shape.
 */
export const createUnderProposalKey = async <T>(
  client: Pick<PrismaClient, '$transaction' | 'outreach'>,
  args: {
    proposalKey: string
    organizationSlug: string
    outreachType: OutreachType
  },
  // Given the card's saved draft this create replaced, if any, so the new
  // row names it: a tab still open on that draft then finds its send taken.
  create: (
    tx: Prisma.TransactionClient,
    supersededDraftId: number | null,
  ) => Promise<T>,
  load: (id: number) => Promise<T>,
): Promise<T> => {
  const { proposalKey, organizationSlug, outreachType } = args
  const holderOf = (c: Pick<Prisma.TransactionClient, 'outreach'>) =>
    c.outreach.findUnique({
      where: { proposalKey },
      select: {
        id: true,
        organizationSlug: true,
        outreachType: true,
        status: true,
      },
    })
  type Holder = NonNullable<Awaited<ReturnType<typeof holderOf>>>
  const refusalFor = (holder: Holder) =>
    proposalHolderRefusal(holder, organizationSlug, outreachType)

  return client
    .$transaction(async (tx) => {
      let supersededDraftId: number | null = null
      const holder = await holderOf(tx)
      if (holder) {
        const refusal = refusalFor(holder)
        if (refusal) throw refusal
        // A saved draft under the key is this card's own earlier work that
        // this create supersedes. Keeping it would leave a keyless draft in
        // the hub's one slot, so it goes (its image is left in the bucket,
        // the lesser harm); any other unpaid row just gives up the key.
        if (holder.status === OutreachStatus.draft) {
          const { count } = await tx.outreach.deleteMany({
            where: { id: holder.id, status: OutreachStatus.draft },
          })
          if (count > 0) supersededDraftId = holder.id
        } else {
          await tx.outreach.update({
            where: { id: holder.id },
            data: { proposalKey: null, cardProposalKey: proposalKey },
          })
        }
      }
      return create(tx, supersededDraftId)
    })
    .catch(async (err: Error) => {
      // Two taps raced past the read above and the unique index let one
      // through. Its unpaid draft is the one this tap wanted, so hand it
      // back the way a first create would.
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err
      }
      const winner = await holderOf(client)
      if (!winner) throw err
      const refusal = refusalFor(winner)
      if (refusal) throw refusal
      return load(winner.id)
    })
}

// A send in any other status was paid for and booked.
export const UNBOOKED_STATUSES: OutreachStatus[] = [
  OutreachStatus.draft,
  OutreachStatus.pending_payment,
  OutreachStatus.canceled,
  OutreachStatus.denied,
  OutreachStatus.failed,
]

// The rows a send would duplicate: the other sends of its card, and those
// built from the same saved draft.
export const sameLineage = (
  row: Pick<Outreach, 'sourceDraftOutreachId' | 'cardProposalKey'>,
): Prisma.OutreachWhereInput[] => [
  ...(row.sourceDraftOutreachId === null
    ? []
    : [{ sourceDraftOutreachId: row.sourceDraftOutreachId }]),
  ...(row.cardProposalKey === null
    ? []
    : [
        { cardProposalKey: row.cardProposalKey },
        { proposalKey: row.cardProposalKey },
      ]),
]
