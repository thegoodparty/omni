import { BadRequestException, Injectable } from '@nestjs/common'
import { v7 as uuidv7 } from 'uuid'
import type {
  ResidentMatchCandidate,
  ResidentMatchResponse,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { ContactsService } from '@/contacts/services/contacts.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import type {
  ContactUploadMatchCandidateRow,
  ContactUploadMatchInputRow,
} from '@/peopleDb/databricks/contactUploadMatchSql.util'
import { ListPeopleDTO } from '@/peopleDb/schemas/people.schema'
import {
  addressParts,
  firstNameAliases,
  nameKey,
  rankCandidates,
} from '@/contactUploads/util/contactUploadMatching.util'
import {
  normalizePhone,
  normalizeZip,
} from '@/contactUploads/util/contactUploadCsv.util'
import { ResidentJoinService } from './residentJoin.service'
import type { Organization, ResidentProfile, User } from '@/generated/prisma'

// The resident is on the screen waiting, so this read gets a fraction of the
// statement's own 60s ceiling. A cold warehouse resume already eats 10-20s, so
// the budget is generous enough to absorb one and still hand the resident an
// answer.
const DEFAULT_MATCH_BUDGET_MS = 15_000

const matchBudgetMs = (): number =>
  Number(process.env.RESIDENT_MATCH_TIMEOUT_MS) || DEFAULT_MATCH_BUDGET_MS

const UNAVAILABLE: ResidentMatchResponse = {
  outcome: 'unavailable',
  residentPersonId: null,
  candidate: null,
  match: null,
  confirmable: false,
}

type ShownCandidate = ResidentMatchCandidate

const matchRowOf = (
  user: User,
  profile: ResidentProfile,
): ContactUploadMatchInputRow => {
  const firstKey = nameKey(user.firstName)
  const { house, houseKey, streetKey, streetNameKey } = addressParts(
    profile.addressLine1,
  )
  return {
    rowIndex: 0,
    firstKey,
    firstAliases: firstNameAliases(firstKey),
    lastKey: nameKey(user.lastName),
    // The phone the resident verified in Clerk, formatted into the L2 shape
    // the statement compares `VoterTelephones_CellPhoneFormatted` against
    // (`(xxx) xxx-xxxx`); an E.164 value would never equal it. A number with no
    // verification stamp is one typed into a form and proves nothing, so it
    // sends null and `phoneAgrees` stays false. A Clerk-verified number is a
    // mobile, so nothing is ever sent as a landline.
    cell: user.phoneVerifiedAt ? normalizePhone(user.phone) : null,
    landline: null,
    house,
    houseKey,
    streetKey,
    streetNameKey,
    zip: normalizeZip(profile.zip),
  }
}

// The resident's own match: one row through the contact-import engine, and at
// most one candidate handed back for the resident to recognise.
//
// Three properties are load-bearing and deliberate:
//
// - Inline. The resident is waiting, so the read runs in the request and the
//   response carries its answer. It never runs in a job.
// - One candidate, never a list. A resident is asked "Is this you?" once and
//   either confirms or says no; a list would ask them to pick a stranger out
//   of their neighbours.
// - Never blocking. Every way the read can fail (no district resolved, no
//   warehouse, over budget) ends in `unavailable` with nothing written, so the
//   resident continues and the step stays retryable. Onboarding is not a place
//   to hold someone on an error screen.
//
// Nothing here writes `contact_upload_match`: that table needs a parent
// ContactUpload, and one resident must not mint one.
//
// `User.residentPersonId` is written on an explicit reject of a candidate the
// resident was shown, and on nobody to show (an empty or unshowable candidate
// set) — both mint the resident their own uuid v7 under the write-once guard
// (ADR `2026-12-17-a-nobody-match-mints-the-residents-own-id`). A confirm binds
// the candidate's REAL person id, and only when the candidate is the unique
// name match and the Clerk-verified phone agrees with the file's number for
// them: the phone is the one field the resident does not type here, so it is
// the second channel the gate binds on (ADR
// `2026-12-18-resident-confirm-on-a-verified-phone`).
@Injectable()
export class ResidentMatchService extends createPrismaBase(MODELS.User) {
  constructor(
    private readonly residentJoin: ResidentJoinService,
    private readonly contacts: ContactsService,
    private readonly voterQuery: VoterQueryService,
  ) {
    super()
  }

  // With no decision: run the match. With one: record the resident's answer.
  //
  // A reject is the resident telling us the offered candidate is not them:
  // they were shown somebody and said no, which is an affirmative answer about
  // themselves even though it names nobody, so it mints them their own id and
  // the step is settled. "Nobody to show" — an empty or unshowable candidate
  // set — mints the same way (ADR 2026-12-17): the resident gave their name and
  // address and has nobody in the file worth offering, and leaving the column
  // null would leave them with no person at all. Both also seed them onto the
  // office's civic panel in the contact status the CRM reads.
  async match(
    officeSlug: string,
    user: User,
    decision?: 'confirm' | 'reject',
  ): Promise<ResidentMatchResponse> {
    const { organization } = await this.residentJoin.assertConsented(
      officeSlug,
      user,
    )

    // Already answered, on this visit or an earlier one. The step renders the
    // answer it already has rather than re-running a match the resident has no
    // way to undo. The seed is called here too: it only writes when the person
    // has no civic_panel row at all, so it backfills a resident whose id was
    // minted before this seed existed, and is a no-op for everyone else.
    if (user.residentPersonId) {
      await this.residentJoin.seedPanelMember(
        organization.slug,
        user.residentPersonId,
      )
      return {
        outcome: 'settled',
        residentPersonId: user.residentPersonId,
        candidate: null,
        match: null,
        confirmable: false,
      }
    }

    if (decision === 'confirm') {
      // A confirm binds a write-once, `@unique` column to somebody's record, so
      // it cannot rest on a claim: the request carries no person id and no
      // phone (`ResidentMatchRequestSchema`), and the match re-runs from the
      // caller's OWN stored name, address and Clerk-verified phone rather than
      // from anything the body could say.
      //
      // The gate is the one that decided `confirmable` on the offer: the unique
      // name match, a first name not a typo, and the verified phone agreeing
      // with the file's number for that candidate. The typed address is not a
      // second channel, so a candidate whose only agreement is the address is
      // not confirmable. A read we could not finish wrote nothing and stays
      // retryable, the same answer the offer gives.
      const offered = await this.offerTo(organization, user)
      if (!offered) return UNAVAILABLE
      if (!offered.response?.confirmable || !offered.personId) {
        throw new BadRequestException(
          'We can only confirm this match against the phone number you verified',
        )
      }
      // The candidate's real voter-file person id, read back from the statement
      // run on the caller's own data — never an id or phone from the body.
      return this.record(organization, user, offered.personId, 'settled')
    }

    // The resident knows who they are and the candidate is not them: our own
    // record for them, minted now because they answered. Idempotent through
    // the write-once guard below, so a double-clicked reject mints one id.
    if (decision === 'reject')
      return this.record(organization, user, uuidv7(), 'new')

    return this.runMatch(organization, user)
  }

  // What the resident is looking at, given their address and name.
  private async runMatch(
    organization: Organization,
    user: User,
  ): Promise<ResidentMatchResponse> {
    const offered = await this.offerTo(organization, user)
    if (!offered) return UNAVAILABLE
    // Nobody to show is an ending, not a retry: the resident gave their name
    // and address and the file has no one worth offering them, so we mint
    // their own id exactly as an explicit reject does. The alternative — write
    // nothing and ask again on a later visit — leaves every such resident with
    // no person at all, so the office cannot reach them and nothing in the
    // product can record who they are.
    if (!offered.candidate || !offered.response)
      return this.record(organization, user, uuidv7(), 'new')
    return offered.response
  }

  private async offerTo(
    organization: Organization,
    user: User,
  ): Promise<{
    candidate: ResidentMatchCandidate | null
    // The voter-file person the card names, which is what a confirm binds.
    personId: string | null
    // Null when no candidate survived to show: the caller mints instead.
    response: ResidentMatchResponse | null
  } | null> {
    const profile = await this.client.residentProfile.findUnique({
      where: { userId: user.id },
    })
    // The step sits behind the address page, so a missing profile is a page
    // opened out of order rather than a resident who skipped something.
    if (!profile) throw new BadRequestException('Answer the address step first')
    // No name to gate on means the engine cannot score the resident at all (it
    // joins on the last name first), so this is an incomplete input, not
    // "nobody matches". It is `unavailable`, which writes nothing and stays
    // retryable: a provider-created account can reach this step with an empty
    // name (`Session.guard.ts` creates one from `firstName ?? ''`, and this
    // flow has no name field).
    if (!user.firstName || !user.lastName) {
      this.logger.warn(
        { userId: user.id },
        'resident match has no name to score; nothing is written',
      )
      return null
    }

    const read = await this.readCandidate(
      organization,
      matchRowOf(user, profile),
    )
    if (!read) return null

    const ranked = offeredCandidates(read.candidates)
    const [top, runnerUp] = ranked
    const shown = top ? read.people.get(top.candidate.personId) : undefined

    // `offeredCandidates` has already dropped everybody not worth showing: a
    // first name one edit away with nothing else to corroborate it is a coin
    // flip between two people, and several people sharing the name with
    // nothing agreeing is no single person to recognise. Both answer `new`
    // rather than ask. A surviving candidate with no read-back person is the
    // same answer. `new` here is the caller's cue to mint — the same ending as
    // nobody at all (the caller records the mint).
    if (!top || !shown)
      return { candidate: null, personId: null, response: null }

    // A tie is not a match. The import engine requires the top candidate to
    // outscore every other, and the resident path needs that more than the
    // import does: binding the wrong half of a Sr/Jr pair to a write-once,
    // `@unique` column locks the right one out of their own account. A tie
    // still shows the name (so the resident can say "that's not me"), but it
    // is not verified and cannot be confirmed. It is a tie among the candidates
    // worth showing, because the others were never a question this screen asks.
    const decidesIt = !runnerUp || top.score > runnerUp.score

    // The name the resident typed, unless the voter's first name is an exact
    // match. `isWorthShowing` lets a prefix ('Mic' for Michael) through when
    // nobody else shares the surname, and a typo through when the address
    // agrees, so echoing the voter's first name would make this route answer a
    // name by its prefix or by one wrong letter — the same name-to-voter-file
    // lookup the other withholdings exist to stop, arriving through the one
    // field still unmasked. The last name needs no guard: it is the engine's
    // own gate, so the caller supplied it.
    //
    // Nothing the voter file holds beyond that name is returned. Age is
    // withheld outright, and `addressLine` is never the voter file's line: it
    // is always null, because the street the resident typed is already in
    // their own profile and echoing the file's would turn the card into a
    // name-to-address lookup. `match` is withheld too (always null): the fact
    // flags would tell the caller precisely which of their typed fields agreed
    // with the file, which is the existence answer this step cannot avoid but
    // must not make cheap to read back. A card built only from what the caller
    // brought can still be recognised and refused; it just cannot be used to
    // read the file back.
    const disclosed: ResidentMatchCandidate = {
      firstName:
        top.candidate.firstNameMatch === 'exact'
          ? shown.firstName
          : user.firstName,
      lastName: shown.lastName,
      age: null,
      addressLine: null,
    }

    // The second channel is the phone the resident verified in Clerk against
    // the file's number for this candidate (`phoneAgrees`, a checked comparison
    // of the number the statement was sent). The address is typed on the form,
    // so `addressAgrees` alone is not corroboration. Requiring the verified
    // stamp here as well keeps the gate honest on its own terms: a row that
    // claims a phone agreement for an account with no verified number is not
    // something to bind on.
    const confirmable =
      decidesIt &&
      top.candidate.firstNameMatch !== 'typo' &&
      top.candidate.phoneAgrees &&
      Boolean(user.phoneVerifiedAt) &&
      normalizePhone(user.phone) !== null

    return {
      candidate: shown,
      personId: top.candidate.personId,
      response: {
        // `verified` vs `needs_confirmation` and `new` remain the one existence
        // signal this step cannot avoid: the screen exists to ask "Is this
        // you?". The ADR records that as a residual risk, narrowed to the
        // minimum the screen needs.
        outcome:
          decidesIt && isVerified(top.candidate)
            ? 'verified'
            : 'needs_confirmation',
        residentPersonId: null,
        candidate: disclosed,
        match: null,
        confirmable,
      },
    }
  }

  // The candidate, and the person behind it, read inside one budget. A
  // failure or the budget running out is `null`, never a throw: the caller
  // turns both into `unavailable`.
  private async readCandidate(
    organization: Organization,
    row: ContactUploadMatchInputRow,
  ): Promise<{
    candidates: ContactUploadMatchCandidateRow[]
    people: Map<string, ShownCandidate>
  } | null> {
    const abort = new AbortController()
    const budgetMs = matchBudgetMs()
    let timer: NodeJS.Timeout | undefined
    const outOfTime = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), budgetMs)
    })

    const read = this.readWithinDistrict(organization, row, abort.signal).catch(
      (err: Error) => {
        // A read cut off by the budget below has already said why.
        if (!abort.signal.aborted) {
          this.logger.warn(
            { err, organizationSlug: organization.slug },
            'resident match read failed; the resident continues unmatched',
          )
        }
        return null
      },
    )

    const result = await Promise.race([read, outOfTime])
    clearTimeout(timer)
    if (result === null) {
      abort.abort()
      this.logger.warn(
        { organizationSlug: organization.slug, budgetMs },
        'resident match read did not answer; the resident continues unmatched',
      )
    }
    return result
  }

  // A district that cannot be resolved is `null`, which the caller turns into
  // `unavailable` with nothing written. It is NOT "nobody to show": a
  // `resolveEligibleDistrict` failure does more than look for a district (org
  // reads, an eligibility assertion, a dataset flag), so a transient failure
  // lands here too and the step must stay retryable. `null` writes nothing, so
  // there is no identity to undo.
  private async readWithinDistrict(
    organization: Organization,
    row: ContactUploadMatchInputRow,
    signal: AbortSignal,
  ): Promise<{
    candidates: ContactUploadMatchCandidateRow[]
    people: Map<string, ShownCandidate>
  } | null> {
    const district = await this.contacts
      .resolveEligibleDistrict(organization)
      .catch((err: Error) => {
        this.logger.warn(
          { err, organizationSlug: organization.slug },
          'resident match has no district; nothing is written',
        )
        return null
      })
    if (!district) return null

    const candidates = await this.voterQuery.matchContactUploadRows(
      district.districtId,
      district.dataset,
      [row],
      { signal, strictAddress: true },
    )
    // Ranked here, not read off the statement's row order, so the person this
    // reads back is the same one runMatch offers the resident. The statement
    // already orders by the same score, but only one of the two orderings may
    // decide who gets shown.
    const [top] = offeredCandidates(candidates)
    // One screen shows one person, so only the strongest offered candidate gets
    // read back.
    if (!top) {
      return { candidates, people: new Map() }
    }

    const { people } = await this.voterQuery.findPeople(
      ListPeopleDTO.create({
        districtId: district.districtId,
        filters: { id: { in: [top.candidate.personId] } },
        resultsPerPage: 1,
        page: 1,
        skipCount: true,
      }),
      district.dataset,
      { signal },
    )
    const [person] = people
    // The statement found somebody worth showing and the read-back could not
    // name them. That is an incomplete read, not "nobody": the resident never
    // got to see an answer, so it stays retryable and writes nothing.
    if (!person) {
      this.logger.warn(
        { organizationSlug: organization.slug },
        'resident match candidate could not be read back; nothing is written',
      )
      return null
    }

    return {
      candidates,
      people: new Map([
        [
          person.id,
          {
            firstName: person.firstName,
            lastName: person.lastName,
            age: person.age,
            addressLine: person.address.line1,
          },
        ],
      ]),
    }
  }

  // Records the resident's own answer: the minted id for a reject or nobody to
  // show, and the candidate's own person id for a confirm. Null when the id is
  // already another account's, which reads to the resident the same as an
  // unfinished match: nothing recorded, and they can come back. The collision
  // is logged without the id, which belongs to somebody else.
  //
  // Written only while the column is still null, so two overlapping answers
  // cannot overwrite each other: a double-clicked reject would otherwise mint
  // two people and hand back an id that is no longer the stored one. The loser
  // of that race reads back the winner's answer, which is what the resident
  // ends up seeing either way.
  private async record(
    organization: Organization,
    user: User,
    personId: string,
    outcome: 'settled' | 'new',
  ): Promise<ResidentMatchResponse> {
    let recorded = personId
    try {
      const { count } = await this.client.user.updateMany({
        where: { id: user.id, residentPersonId: null },
        data: { residentPersonId: personId },
      })
      if (count === 0) {
        const current = await this.client.user.findUnique({
          where: { id: user.id },
          select: { residentPersonId: true },
        })
        recorded = current?.residentPersonId ?? recorded
        await this.residentJoin.seedPanelMember(organization.slug, recorded)
        return {
          outcome: 'settled',
          residentPersonId: current?.residentPersonId ?? null,
          candidate: null,
          match: null,
          confirmable: false,
        }
      }
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err
      this.logger.warn(
        { userId: user.id },
        'resident match person is already another account; nothing recorded',
      )
      return UNAVAILABLE
    }
    await this.residentJoin.seedPanelMember(organization.slug, recorded)
    return {
      outcome,
      residentPersonId: personId,
      candidate: null,
      match: null,
      confirmable: false,
    }
  }
}

// A candidate the resident is shown at all. A first name one edit away from
// theirs with nothing else to corroborate it is a coin flip between two
// people, and several people sharing the name with none of them agreeing is no
// single person to recognise, so both answer `new` instead of asking.
const isWorthShowing = (candidate: ContactUploadMatchCandidateRow): boolean => {
  if (candidate.phoneAgrees || candidate.addressAgrees) return true
  return candidate.firstNameMatch !== 'typo' && candidate.candidateCount === 1
}

// The strongest a match gets: a first name closer than a typo and one hard
// identifier agreeing, which is the import engine's own auto-match rule. The
// name gate is kept rather than relaxed to any-two-of-three, because address
// and phone agreeing under a different surname is a co-resident. Being
// `verified` also needs the top candidate to outscore the runner-up; that part
// is decided at the call site, where the runner-up is known.
const isVerified = (candidate: ContactUploadMatchCandidateRow): boolean =>
  candidate.firstNameMatch !== 'typo' &&
  (candidate.phoneAgrees || candidate.addressAgrees)

// The candidates this screen asks about at all, strongest first. Filtering
// before ranking what is shown and confirmed is what keeps a stronger
// candidate the resident flow refuses to ask about from vetoing one it would:
// an exact name-only namesake outranks the resident's own address match when
// that name is one edit away, and answering `new` instead would throw away the
// only candidate with a hard identifier agreeing.
const offeredCandidates = (
  candidates: ContactUploadMatchCandidateRow[],
): Array<{ candidate: ContactUploadMatchCandidateRow; score: number }> =>
  rankCandidates(candidates).filter(({ candidate }) =>
    isWorthShowing(candidate),
  )
