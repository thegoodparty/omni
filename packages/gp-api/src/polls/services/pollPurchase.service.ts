import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'
import { ElectedOfficeService } from 'src/electedOffice/services/electedOffice.service'
import { Poll } from 'src/generated/prisma'
import { isUniqueConstraintError } from 'src/prisma/util/prismaErrors.util'
import { PurchaseHandler } from 'src/payments/purchase.types'
import { outreachPaymentDescription } from 'src/payments/util/outreachPaymentDescription.util'
import { calcTextAmountInCents } from 'src/shared/util/textPricing.util'
import { UsersService } from 'src/users/services/users.service'
import { StripeService } from 'src/vendors/stripe/services/stripe.service'
import { version as uuidVersion } from 'uuid'
import z from 'zod'
import { PollsService } from './polls.service'
import { MAX_POLL_MESSAGE_LENGTH } from '../schemas/poll.schema'
import { APIPollStatus, derivePollStatus } from '../polls.types'
import { PinoLogger } from 'nestjs-pino'

const MAX_CONSTITUENTS_PER_RUN = 10000

const uuidV7Schema = z.string().refine(
  (value) => {
    try {
      return uuidVersion(value) === 7
    } catch {
      return false
    }
  },
  {
    message: 'Invalid UUIDv7',
  },
)

enum PollPurchaseType {
  new = 'new',
  expansion = 'expansion',
}

const PollPurchaseMetadataSchema = z.union([
  z.object({
    pollPurchaseType: z.literal(PollPurchaseType.new),
    pollId: uuidV7Schema,
    name: z.string().min(1).max(100),
    message: z.string().min(1).max(MAX_POLL_MESSAGE_LENGTH),
    imageUrl: z.string().url().nullable().default(null),
    audienceSize: z.coerce.number().int().min(1).max(MAX_CONSTITUENTS_PER_RUN),
    scheduledDate: z.string().datetime(),
  }),
  z.object({
    pollPurchaseType: z
      .literal(PollPurchaseType.expansion)
      .optional()
      .default(PollPurchaseType.expansion),
    pollId: uuidV7Schema,
    count: z.coerce.number().int().min(1).max(MAX_CONSTITUENTS_PER_RUN),
    scheduledDate: z.string().datetime().optional(),
  }),
])

@Injectable()
export class PollPurchaseHandlerService implements PurchaseHandler<unknown> {
  constructor(
    private readonly pollsService: PollsService,
    private readonly electedOfficeService: ElectedOfficeService,
    private readonly usersService: UsersService,
    private readonly stripeService: StripeService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PollPurchaseHandlerService.name)
  }

  async validatePurchase(rawMetadata: unknown): Promise<void> {
    const result = PollPurchaseMetadataSchema.safeParse(rawMetadata)
    if (!result.success) {
      throw new BadRequestException(result.error.message)
    }
    if (result.data.pollPurchaseType !== PollPurchaseType.expansion) {
      return
    }

    // Fulfillment runs after the card is charged, so whatever it would refuse
    // for an expansion is refused here first, before payment. userId is the
    // authenticated buyer, merged by PurchaseService over any client value.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const userId = (rawMetadata as Record<string, string>)?.userId
    if (!userId) {
      throw new BadRequestException('No userId found in purchase metadata')
    }
    const poll = await this.findPollToExpand(
      result.data.pollId,
      parseInt(userId),
    )
    if (derivePollStatus(poll) !== APIPollStatus.COMPLETED) {
      throw new BadRequestException(
        "This poll isn't finished yet. You can gather more feedback once it is.",
      )
    }
  }

  async calculateAmount(rawMetadata: unknown): Promise<number> {
    const metadata = PollPurchaseMetadataSchema.parse(rawMetadata)

    return metadata.pollPurchaseType === PollPurchaseType.expansion
      ? calcTextAmountInCents(metadata.count)
      : calcTextAmountInCents(metadata.audienceSize)
  }

  getProductName(rawMetadata: unknown): string {
    const metadata = PollPurchaseMetadataSchema.parse(rawMetadata)
    return outreachPaymentDescription(
      'poll',
      metadata.pollPurchaseType === PollPurchaseType.expansion
        ? metadata.count
        : metadata.audienceSize,
    )
  }

  async handlePollPostPurchase(
    sessionId: string,
    rawMetadata: unknown,
  ): Promise<void> {
    const metadata = PollPurchaseMetadataSchema.parse(rawMetadata)

    this.logger.info(
      { metadata },
      `Poll checkout session completed: sessionId=${sessionId} metadata=`,
    )

    // userId is set server-side from the authenticated purchaser by
    // createCustomCheckoutSession / completeFreePurchase, so it is the trusted
    // identity for this purchase. Both the new-poll and expansion paths scope to
    // the buyer's own elected office through it.
    // Stripe metadata typed as Metadata (Record<string, string>) — no generic parameterization
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const userId = (rawMetadata as Record<string, string>)?.userId
    if (!userId) {
      throw new BadRequestException('No userId found in session metadata')
    }

    const user = await this.usersService.findUser({ id: parseInt(userId) })
    if (!user) {
      throw new BadRequestException(`User not found: ${userId}`)
    }

    if (metadata.pollPurchaseType === PollPurchaseType.expansion) {
      return this.processExpansion(metadata, user.id, sessionId)
    }

    return this.processNewPoll(metadata, user.id)
  }

  /**
   * Shared logic for expanding an existing poll with additional recipients.
   */
  private async processExpansion(
    metadata: z.infer<typeof PollPurchaseMetadataSchema> & {
      pollPurchaseType: PollPurchaseType.expansion
    },
    userId: number,
    sessionId: string,
  ): Promise<void> {
    const poll = await this.findPollToExpand(metadata.pollId, userId)

    try {
      await this.pollsService.expandPoll({
        pollId: poll.id,
        additionalRecipientCount: metadata.count,
        scheduledDate: metadata.scheduledDate
          ? new Date(metadata.scheduledDate)
          : new Date(),
        checkoutSessionId: sessionId,
      })
    } catch (error) {
      if (!(error instanceof BadRequestException)) {
        throw error
      }
      await this.reconcileRefusedPollExpansion(poll.id, userId, sessionId)
    }
  }

  private async findPollToExpand(
    pollId: string,
    userId: number,
  ): Promise<Poll> {
    // Verify the poll belongs to the paying user's elected office before
    // mutating it. pollId comes from checkout metadata; without this check a
    // user could expand (and schedule texts on) another office's poll (IDOR),
    // matching the ensurePollAccess check the standard poll routes enforce.
    //
    // Checked against every office the userId holds rather than one row from an
    // unordered findFirst({ where: { userId } }). A holder can own several
    // elected_office rows — @@unique([userId]) is gone (hence the advisory lock
    // in ElectedOfficeService.create) and create refuses only *overlapping*
    // terms, so consecutive terms coexist. Comparing against a single arbitrary
    // pick would refuse to expand the holder's own poll whenever the pick was
    // their other term, and ForbiddenException is not the BadRequestException
    // paymentEventsService acknowledges as permanent, so Stripe would redeliver
    // for days into a check that keeps failing the same way. The office
    // granularity is not a trust boundary within one user: processNewPoll files
    // new polls under whichever of their offices it draws.
    const electedOffices = await this.electedOfficeService.findMany({
      where: { userId },
    })
    if (electedOffices.length === 0) {
      throw new BadRequestException(
        `Elected office not found for userId ${userId} poll ${pollId}`,
      )
    }

    const poll = await this.pollsService.findUnique({
      where: { id: pollId },
    })
    if (!poll) {
      // BadRequest, like the missing office above: paymentEventsService acks
      // only BadRequest, and a poll that is gone is gone on every redelivery.
      throw new BadRequestException(`Poll not found: ${pollId}`)
    }
    if (
      !poll.electedOfficeId ||
      !electedOffices.some((office) => office.id === poll.electedOfficeId)
    ) {
      throw new ForbiddenException(
        'You do not have permission to expand this poll',
      )
    }
    return poll
  }

  // expandPoll refused, so this call expanded nothing. What that means for
  // the purchase depends on the poll it left behind:
  //
  //   - This checkout already expanded it. completeCheckoutSession stamps
  //     postPurchaseCompletedAt only after the handler returns, and the browser
  //     (PollPayment.tsx) and Stripe's checkout.session.completed webhook both
  //     call it within a second of payment, so both run this handler. The
  //     winner's optimistic update commits the expansion and its checkout id in
  //     one write; the loser re-reads, finds the poll no longer COMPLETED, and
  //     lands here. Same shape as reconcileDuplicatePollCreate below.
  //   - Anything else: the poll cannot take this expansion, and the buyer has
  //     paid for it. In practice a different checkout expanded it first.
  //     validatePurchase refuses a checkout for a poll that is not COMPLETED,
  //     but two checkouts opened while it was (two tabs) both pass, and a poll
  //     takes one expansion at a time. The first fulfilled wins and this one
  //     is refunded.
  private async reconcileRefusedPollExpansion(
    pollId: string,
    userId: number,
    sessionId: string,
  ): Promise<void> {
    const existing = await this.pollsService.findUnique({
      where: { id: pollId },
    })

    if (!existing) {
      // Deleted between the refusal and this re-read, so whether this checkout
      // expanded it first can no longer be told, and a refund could repay a
      // delivered expansion. Rethrow a non-BadRequest so Stripe redelivers;
      // the next attempt meets the deletion in findPollToExpand, whose
      // BadRequest the webhook acknowledges.
      throw new ConflictException(
        `Poll ${pollId} refused the expansion but could not be re-read`,
      )
    }

    if (existing.expansionCheckoutSessionId === sessionId) {
      // Return normally so completeCheckoutSession stamps the marker. No
      // pollExpansion job: the winning expandPoll sent it with its update,
      // and a second one would sample and text a second batch of
      // constituents.
      this.logger.info(
        { pollId, userId, sessionId },
        'Poll already expanded for this purchase; skipping duplicate fulfillment',
      )
      return
    }

    await this.refundUnfulfillableExpansion(pollId, userId, sessionId)

    // BadRequest so the webhook acknowledges it: the refund is done, and
    // every redelivery would meet the same refusal.
    throw new BadRequestException(
      'This poll is already gathering more feedback, so we refunded this payment.',
    )
  }

  private async refundUnfulfillableExpansion(
    pollId: string,
    userId: number,
    sessionId: string,
  ): Promise<void> {
    let refundId: string | null = null
    try {
      const session =
        await this.stripeService.retrieveCheckoutSession(sessionId)
      const paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id
      // No PaymentIntent means a promotion code covered the whole order, so
      // nothing was charged.
      if (paymentIntentId) {
        // Keyed on the checkout so the racing caller and any redelivery
        // replay this refund instead of issuing another.
        const refund = await this.stripeService.refundPaymentIntent(
          paymentIntentId,
          `poll-expansion-refund-${sessionId}`,
        )
        refundId = refund.id
      }
    } catch (err) {
      this.logger.error(
        { err, pollId, userId, sessionId },
        'Failed to refund a poll expansion the poll could not take',
      )
      // Not a BadRequest, so the webhook rethrows and Stripe redelivers into
      // another refund attempt.
      throw new BadGatewayException('Failed to refund the poll expansion')
    }

    this.logger.warn(
      { pollId, userId, sessionId, refundId },
      'Refunded a poll expansion checkout another expansion beat',
    )
  }

  /**
   * Shared logic for creating a new poll after purchase.
   */
  private async processNewPoll(
    metadata: z.infer<typeof PollPurchaseMetadataSchema> & {
      pollPurchaseType: PollPurchaseType.new
    },
    userId: number,
  ): Promise<void> {
    const electedOffice = await this.electedOfficeService.findFirst({
      where: { userId },
    })

    if (!electedOffice) {
      throw new BadRequestException(
        `Elected office not found for userId ${userId} poll ${metadata.pollId}`,
      )
    }

    try {
      await this.pollsService.create({
        id: metadata.pollId,
        name: metadata.name,
        electedOfficeId: electedOffice.id,
        messageContent: metadata.message,
        imageUrl: metadata.imageUrl,
        targetAudienceSize: metadata.audienceSize,
        scheduledDate: metadata.scheduledDate,
      })
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error
      }
      await this.reconcileDuplicatePollCreate(metadata.pollId, userId)
    }
  }

  // P2002 here is always the poll primary key: `poll` has no other unique
  // constraint (see prisma/schema/poll.prisma — @@index([electedOfficeId, id])
  // is a plain index), and the id is not a sequence that could hand out a
  // taken value. Migration 20251009163918_polls_new_pk retyped poll.id from
  // SERIAL to TEXT and ran DROP SEQUENCE "Poll_id_seq", so every id the
  // application writes is supplied explicitly. On this path it is
  // metadata.pollId, minted in the browser at CreatePoll.tsx (useState(uuidv7))
  // and carried through Stripe checkout metadata — the same value for every
  // fulfillment attempt of the same checkout.
  //
  // So a duplicate is not a collision, it is the same purchase being fulfilled
  // twice, which this pipeline actively invites:
  //   - completeCheckoutSession in payments/services/purchase.service.ts
  //     documents its own race — it reads postPurchaseCompletedAt off the
  //     PaymentIntent and writes it only after the handler returns, so two
  //     callers that both read before either writes both run the handler. The
  //     two callers race by construction: the Stripe webhook
  //     (checkout.session.completed) and the browser calling
  //     completeCheckoutSession from PollPayment.tsx on redirect, both within
  //     the same second or so of payment.
  //   - Stripe webhook delivery is at-least-once and retries on any non-2xx.
  //     The marker is written after the handler by design ("to allow retries on
  //     failure"), so any failure downstream of the insert — in the same
  //     handler or in the webhook plumbing above it — brings the redelivery
  //     back through this create with the row already committed.
  // That docstring's own prescription is that handlers implement their own
  // idempotency by checking for existing records; the poll handler was the one
  // that never did, so the loser of the race 500'd instead of no-opping.
  //
  // Deliberately catch-and-reconcile rather than a findUnique pre-check: a
  // pre-check reproduces exactly the read-then-write window that causes this,
  // whereas the primary key settles it in the database. This matches the
  // established idiom here (raceOpponent/services/contrastEngine.service.ts,
  // campaignStory/services/campaignStory.service.ts).
  private async reconcileDuplicatePollCreate(
    pollId: string,
    userId: number,
  ): Promise<void> {
    const existing = await this.pollsService.findUnique({
      where: { id: pollId },
    })

    if (!existing) {
      // The row was there a moment ago (that is what P2002 means) and is gone
      // now — a delete landed in between. Nothing was fulfilled, so refuse to
      // report success: rethrowing a non-BadRequest lets the webhook surface it
      // and Stripe redeliver, and the next attempt inserts cleanly.
      throw new ConflictException(
        `Poll ${pollId} conflicted on create but could not be re-read`,
      )
    }

    // Ownership is settled against every office this userId holds, not against
    // the one office the create above happened to draw. A user can hold more
    // than one elected_office row: the @@unique([userId]) constraint is gone
    // (see the advisory lock in ElectedOfficeService.create, which exists
    // because of that) and create only refuses *overlapping* terms, so
    // consecutive terms coexist by design (dateRangesOverlap treats terms as
    // half-open, so term A ending the day term B starts is allowed). The
    // findFirst({ where: { userId } }) that picked electedOffice above has no
    // orderBy, so which of those rows it returns is whatever order Postgres
    // hands back. Comparing against it would let a redelivery that drew the
    // holder's other term read as "belongs to another elected office" and take
    // the permanent-rejection branch below — acking the webhook on a purchase
    // whose marker never got stamped.
    const ownerOffice = existing.electedOfficeId
      ? await this.electedOfficeService.findFirst({
          where: { id: existing.electedOfficeId, userId },
        })
      : null

    if (!ownerOffice) {
      // pollId is client-supplied, so it can in principle name a poll belonging
      // to someone else. Treating that as "already fulfilled" would take the
      // buyer's money and silently hand them nothing, and would hide the
      // collision. Nothing of the other office's is read or written here — the
      // expansion path above refuses the mirror-image case with Forbidden.
      //
      // A conflicting row with no electedOfficeId at all lands here too. Both
      // production create paths always supply one (polls.controller.ts and the
      // create above), so a null-office row is an anomaly no redelivery can
      // resolve — the row is already committed that way — which makes the
      // permanent branch the right one rather than retrying for days.
      //
      // BadRequestException specifically, not Forbidden: the webhook caller in
      // payments/services/paymentEventsService.ts treats BadRequest as a
      // permanent content rejection and acknowledges it, while anything else is
      // rethrown and redelivered by Stripe for days. A client-chosen id that
      // belongs to another office is identical on every redelivery, so retrying
      // it forever buys nothing and buries the signal.
      this.logger.error(
        {
          pollId,
          userId,
          ownerElectedOfficeId: existing.electedOfficeId,
        },
        'Poll purchase supplied a pollId owned by a different elected office',
      )
      throw new BadRequestException(
        `Poll ${pollId} already exists and belongs to another elected office`,
      )
    }

    // Same buyer, same poll: the first fulfillment already created it. Return
    // normally so completeCheckoutSession stamps postPurchaseCompletedAt and
    // the redeliveries stop.
    //
    // Note what this does NOT do: it does not send the pollCreation job.
    // PollsService.create sent it in the winning insert's transaction, so it
    // exists exactly when the row does, and a send here could only duplicate
    // it. A duplicate pollCreation means texting constituents twice and
    // paying for it.
    this.logger.info(
      { pollId, userId, electedOfficeId: ownerOffice.id },
      'Poll already created for this purchase; skipping duplicate fulfillment',
    )
  }
}
