import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CONSTITUENT_FEEDBACK_DESIRED_OUTCOME_MAX_LENGTH,
  CONSTITUENT_FEEDBACK_ISSUE_LABEL_MAX_LENGTH,
  ISSUE_CAPTURE_OFF_ERROR_CODE,
  Person,
} from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import {
  ConstituentFeedbackConfirmation,
  DoorKnockOutcome,
  DoorKnockingMode,
  OrganizationRole,
  OutreachType,
} from '@/generated/prisma'
import type { GeoJsonPolygon } from '@goodparty_org/contracts'
import { FeaturesService } from '@/features/services/features.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { ConstituentFeedbackExtractionService } from '../services/constituentFeedbackExtraction.service'

const service = useTestService()

const DISTRICT_ID = '457a1cd7-4184-f823-49d3-f207af693521'

const GEO_POLY: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [-87.66, 41.89],
      [-87.64, 41.89],
      [-87.65, 41.91],
      [-87.66, 41.89],
    ],
  ],
}

const PEOPLE_PAGINATION = {
  totalResults: 0,
  currentPage: 1,
  pageSize: 1000,
  totalPages: 1,
  hasNextPage: false,
  hasPreviousPage: false,
}

const fakePerson = (overrides: Partial<Person> = {}): Person => ({
  id: randomUUID(),
  lalVoterId: `LAL-${randomUUID()}`,
  firstName: 'Rosa',
  middleName: null,
  lastName: 'Constituent',
  nameSuffix: null,
  age: 44,
  state: 'WY',
  address: {
    line1: '12 Elm St',
    line2: null,
    city: 'Cheyenne',
    state: 'WY',
    zip: '82001',
    zipPlus4: null,
    latitude: null,
    longitude: null,
  },
  cellPhone: '3075550101',
  landline: null,
  email: null,
  isNewContact: false,
  source: 'l2',
  gender: null,
  politicalParty: 'Independent',
  registeredVoter: 'Yes',
  estimatedIncomeAmount: null,
  voterStatus: null,
  earlyVoteStatus: null,
  maritalStatus: null,
  hasChildrenUnder18: null,
  veteranStatus: null,
  homeowner: null,
  businessOwner: null,
  levelOfEducation: null,
  ethnicityGroup: null,
  language: 'English',
  ...overrides,
})

type ModelIssue = {
  issueLabel: string
  stance: string | null
  desiredOutcome: string | null
}

const COMPOST: ModelIssue = {
  issueLabel: 'Compost collection',
  stance: 'mixed',
  desiredOutcome: 'Weekly pickup',
}

// The issues the model is pretending to return. Each test sets them before
// the capture it wants to shape.
let extraction = {
  issues: [COMPOST] as ModelIssue[],
  confidence: 0.8 as number | null,
}

// Locally and in tests every flag reads as on (the placeholder key), so a test
// about WHICH flag gates a request has to say which ones are on itself.
const onlyFlagOn = (flag: string) => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockImplementation(async ({ feature }) => feature === flag)
  onTestFinished(() => spy.mockRestore())
  return spy
}

const flagsAskedFor = (spy: ReturnType<typeof onlyFlagOn>) =>
  spy.mock.calls.map(([params]) => params.feature)

// issue-capture on for this one user and off for everyone else, so a test
// can tell whose value a request was gated on.
const issueCaptureOnlyFor = (userId: number) => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockImplementation(
      async ({ user, feature }) =>
        feature === 'issue-capture' &&
        (typeof user === 'number' ? user : user.id) === userId,
    )
  onTestFinished(() => spy.mockRestore())
  return spy
}

const createVolunteer = async (slug: string) => {
  const label = `cf-volunteer-${randomUUID()}`
  const user = await service.prisma.user.create({
    data: { email: `${label}@example.com`, clerkId: `user_${label}` },
  })
  await service.prisma.organizationMembership.create({
    data: {
      organizationSlug: slug,
      userId: user.id,
      role: OrganizationRole.volunteer,
    },
  })
  const token = jwt.sign(
    { sub: `user_${label}` },
    process.env.TRANSCRIPTION_SECRET!,
    {
      expiresIn: '1h',
    },
  )
  return {
    user,
    config: {
      headers: {
        'x-organization-slug': slug,
        Authorization: `Bearer ${token}`,
      },
      validateStatus: () => true,
    },
  }
}

const assign = (slug: string, outreachId: number, assigneeUserId: number) =>
  service.prisma.outreachAssignment.create({
    data: { organizationSlug: slug, outreachId, assigneeUserId },
  })

describe('constituent feedback routes', () => {
  let eoSlug: string
  let listId: number
  let entryId: number
  let personId: string

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    eoSlug = `eo-cf-${suffix}`
    extraction = { issues: [COMPOST], confidence: 0.8 }

    vi.spyOn(
      service.app.get(ConstituentFeedbackExtractionService),
      'extract',
    ).mockImplementation(async () => ({
      extraction: { ...extraction, issues: [...extraction.issues] },
      model: 'claude-test',
    }))

    await service.prisma.organization.create({
      data: {
        slug: eoSlug,
        ownerId: service.user.id,
        overrideDistrictId: DISTRICT_ID,
      },
    })
    await service.prisma.electedOffice.create({
      data: { userId: service.user.id, organizationSlug: eoSlug },
    })
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: eoSlug, name: 'Constituents' },
    })

    const person = fakePerson()
    personId = person.id
    vi.spyOn(
      service.app.get(VoterQueryService),
      'findPeople',
    ).mockResolvedValue({ pagination: PEOPLE_PAGINATION, people: [person] })

    const created = await service.client.post(
      '/v1/phone-banking/serve/lists',
      {
        name: 'Compost calls',
        script: 'Calling about the compost pilot.',
        sheetCount: 1,
        voterFileFilterId: filter.id,
        purpose: 'community_input',
        communityInputQuestion: 'Would you take part in a compost pilot?',
      },
      { headers: { 'x-organization-slug': eoSlug } },
    )
    expect(created.status).toBe(201)
    listId = created.data.id

    const entry = await service.prisma.phoneBankingListEntry.findFirstOrThrow({
      where: { phoneBankingListId: listId },
    })
    entryId = entry.id

    const call = await service.client.post(
      `/v1/phone-banking/lists/${listId}/calls`,
      {
        entryId,
        outcome: 'answered',
        personId,
        followUp: 'yes',
      },
      { headers: { 'x-organization-slug': eoSlug } },
    )
    expect(call.status).toBe(201)
  })

  // A function, not a const: `eoSlug` is assigned in beforeEach, and a
  // const here would capture the undefined it holds while describe runs.
  const headers = () => ({ headers: { 'x-organization-slug': eoSlug } })

  const capture = (transcript: string, clientKey = randomUUID()) =>
    service.client.post(
      '/v1/constituent-feedback',
      {
        channel: 'phone_bank',
        entryId,
        personId,
        clientKey,
        transcript,
        captureMethod: 'dictation',
      },
      { ...headers(), validateStatus: () => true },
    )

  it('captures a memo and hands back what the model proposed', async () => {
    const res = await capture('Rosa wants weekly compost pickup.')

    expect(res.status).toBe(201)
    expect(res.data.extractionStatus).toBe('extracted')
    expect(res.data.extraction).toEqual({
      issues: [{ id: expect.any(String), position: 0, ...COMPOST }],
    })
  })

  // One conversation often names two or three issues, and each is its own
  // stance and outcome, in the order they came up.
  it('stores every issue the model heard, in order', async () => {
    const RODENTS = {
      issueLabel: 'Rodents',
      stance: 'opposes',
      desiredOutcome: null,
    }
    extraction = { issues: [COMPOST, RODENTS], confidence: 0.7 }

    const res = await capture('Wants weekly compost pickup, and the rats gone.')

    expect(res.status).toBe(201)
    expect(res.data.extraction).toEqual({
      issues: [
        { id: expect.any(String), position: 0, ...COMPOST },
        { id: expect.any(String), position: 1, ...RODENTS },
      ],
    })
    const issues = await service.prisma.constituentFeedbackIssue.findMany({
      where: { feedbackId: res.data.id },
      orderBy: { position: 'asc' },
    })
    expect(issues).toEqual([
      expect.objectContaining({
        position: 0,
        issueLabel: 'Compost collection',
        proposedIssueLabel: 'Compost collection',
        proposedStance: 'mixed',
      }),
      expect.objectContaining({
        position: 1,
        issueLabel: 'Rodents',
        stance: 'opposes',
        proposedIssueLabel: 'Rodents',
      }),
    ])
  })

  // The list replaces the memo's issues, so removing one is leaving it out,
  // and the issue that stays keeps what the model first said about it.
  it('removes an issue the confirmation leaves out', async () => {
    extraction = {
      issues: [
        COMPOST,
        { issueLabel: 'Rodents', stance: 'opposes', desiredOutcome: null },
      ],
      confidence: 0.7,
    }
    const recorded = await capture('Compost, and the rats.')
    const rodents = recorded.data.extraction.issues[1]

    const confirmed = await service.client.patch(
      `/v1/constituent-feedback/${recorded.data.id}/confirm`,
      {
        issues: [
          {
            issueLabel: 'Rats',
            stance: 'opposes',
            desiredOutcome: 'Sealed bins',
            fromIssueId: rodents.id,
          },
        ],
      },
      headers(),
    )

    expect(confirmed.status).toBe(200)
    expect(confirmed.data.issues).toEqual([
      {
        id: rodents.id,
        position: 0,
        issueLabel: 'Rats',
        stance: 'opposes',
        desiredOutcome: 'Sealed bins',
      },
    ])
    const issues = await service.prisma.constituentFeedbackIssue.findMany({
      where: { feedbackId: recorded.data.id },
    })
    expect(issues).toEqual([
      expect.objectContaining({
        position: 0,
        issueLabel: 'Rats',
        proposedIssueLabel: 'Rodents',
        proposedStance: 'opposes',
        proposedDesiredOutcome: null,
      }),
    ])
  })

  // A confirm whose response is lost on one bar of signal gets tapped again.
  // The second has to land on the same rows, not on whatever now sits at
  // the positions the first one renumbered.
  it('keeps each issue’s row and proposal across a repeated confirm', async () => {
    const issue = (label: string): ModelIssue => ({
      issueLabel: label,
      stance: 'opposes',
      desiredOutcome: null,
    })
    extraction = {
      issues: [issue('Ants'), issue('Bees'), issue('Crows')],
      confidence: 0.7,
    }
    const recorded = await capture('Ants, bees and crows.')
    const [, bees, crows] = recorded.data.extraction.issues
    const body = {
      issues: [
        {
          issueLabel: 'Wasps',
          stance: 'mixed',
          desiredOutcome: null,
          fromIssueId: bees.id,
        },
        {
          issueLabel: 'Crows',
          stance: 'opposes',
          desiredOutcome: null,
          fromIssueId: crows.id,
        },
      ],
    }
    const rows = () =>
      service.prisma.constituentFeedbackIssue.findMany({
        where: { feedbackId: recorded.data.id },
        orderBy: { position: 'asc' },
      })

    for (const attempt of [1, 2]) {
      const confirmed = await service.client.patch(
        `/v1/constituent-feedback/${recorded.data.id}/confirm`,
        body,
        headers(),
      )
      expect(confirmed.status, `attempt ${attempt}`).toBe(200)
      expect(await rows()).toEqual([
        expect.objectContaining({
          id: bees.id,
          position: 0,
          issueLabel: 'Wasps',
          proposedIssueLabel: 'Bees',
        }),
        expect.objectContaining({
          id: crows.id,
          position: 1,
          issueLabel: 'Crows',
          proposedIssueLabel: 'Crows',
        }),
      ])
    }
  })

  // Naming an issue the memo does not hold, or one twice, would attach a
  // proposal to the wrong answer or to two.
  it('refuses an issue id that is not one of the memo’s, or one twice', async () => {
    const recorded = await capture('Rosa wants weekly compost pickup.')
    const compost = recorded.data.extraction.issues[0]
    const confirm = (fromIssueIds: string[]) =>
      service.client.patch(
        `/v1/constituent-feedback/${recorded.data.id}/confirm`,
        {
          issues: fromIssueIds.map((fromIssueId) => ({
            issueLabel: 'Compost',
            stance: null,
            desiredOutcome: null,
            fromIssueId,
          })),
        },
        { ...headers(), validateStatus: () => true },
      )

    expect((await confirm([randomUUID()])).status).toBe(422)
    expect((await confirm([compost.id, compost.id])).status).toBe(422)
    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: recorded.data.id },
      include: { issues: true },
    })
    expect(row.confirmedAt).toBeNull()
    expect(row.issues).toEqual([
      expect.objectContaining({
        id: compost.id,
        issueLabel: COMPOST.issueLabel,
      }),
    ])
  })

  // The model is asked for five at most but nothing makes it; a sixth must
  // not throw away the five before it.
  it('keeps the first five issues when the model returns more', async () => {
    extraction = {
      issues: ['A', 'B', 'C', 'D', 'E', 'F'].map((label) => ({
        issueLabel: label,
        stance: null,
        desiredOutcome: null,
      })),
      confidence: 0.5,
    }

    const res = await capture('Six things.')

    expect(res.status).toBe(201)
    expect(
      res.data.extraction.issues.map(
        (issue: { issueLabel: string }) => issue.issueLabel,
      ),
    ).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  // A blank label is not an issue anyone could confirm or file.
  it('drops an issue the model left unnamed', async () => {
    extraction = {
      issues: [
        { issueLabel: '  ', stance: 'opposes', desiredOutcome: null },
        { issueLabel: 'Rodents', stance: 'opposes', desiredOutcome: null },
      ],
      confidence: 0.5,
    }

    const res = await capture('Something, and the rats.')

    expect(res.status).toBe(201)
    expect(res.data.extraction.issues).toEqual([
      {
        id: expect.any(String),
        position: 0,
        issueLabel: 'Rodents',
        stance: 'opposes',
        desiredOutcome: null,
      },
    ])
  })

  it('confirms a memo that named no issue with an empty list', async () => {
    const recorded = await capture('Rosa wants weekly compost pickup.')

    const confirmed = await service.client.patch(
      `/v1/constituent-feedback/${recorded.data.id}/confirm`,
      { issues: [] },
      headers(),
    )

    expect(confirmed.status).toBe(200)
    expect(confirmed.data.confirmedAt).not.toBeNull()
    expect(confirmed.data.issues).toEqual([])
    expect(
      await service.prisma.constituentFeedbackIssue.count({
        where: { feedbackId: recorded.data.id },
      }),
    ).toBe(0)
    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: recorded.data.id },
    })
    expect(row.confirmation).toBe(ConstituentFeedbackConfirmation.reviewed)
  })

  describe('a skip', () => {
    const skip = (id: string, issues: object[] = []) =>
      service.client.patch(
        `/v1/constituent-feedback/${id}/confirm`,
        { issues, skipped: true },
        { ...headers(), validateStatus: () => true },
      )

    const proposal = (feedbackId: string) =>
      service.prisma.constituentFeedbackUnreviewedIssue.findMany({
        where: { feedbackId },
        orderBy: { position: 'asc' },
      })

    const RODENTS: ModelIssue = {
      issueLabel: 'Rodents',
      stance: 'strongly against',
      desiredOutcome: null,
    }

    // The model's proposal is kept to measure extraction, apart from the
    // memo's issues, so nothing that reads those can count a guess.
    it('confirms the memo with no issues and keeps the proposal apart', async () => {
      extraction = { issues: [COMPOST, RODENTS], confidence: 0.7 }
      const recorded = await capture('Compost, and the rats.')

      const skipped = await skip(recorded.data.id)

      expect(skipped.status).toBe(200)
      expect(skipped.data.confirmedAt).not.toBeNull()
      expect(skipped.data.issues).toEqual([])
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: recorded.data.id },
        include: { issues: true },
      })
      expect(row.confirmation).toBe(ConstituentFeedbackConfirmation.skipped)
      expect(row.issues).toEqual([])
      expect(await proposal(recorded.data.id)).toEqual([
        expect.objectContaining({ position: 0, ...COMPOST }),
        // The model's own stance text, off the vocabulary or not.
        expect.objectContaining({ position: 1, ...RODENTS }),
      ])
    })

    it('shows no issues on the report, the export or the person', async () => {
      const recorded = await capture('Rosa wants weekly compost pickup.')
      await skip(recorded.data.id)
      const { id: outreachId } =
        await service.prisma.outreach.findUniqueOrThrow({
          where: { phoneBankingListId: listId },
        })

      const report = await service.client.get(
        `/v1/constituent-feedback/efforts/${outreachId}/report`,
        headers(),
      )
      const exported = await service.client.get(
        `/v1/constituent-feedback/efforts/${outreachId}/export`,
        { ...headers(), responseType: 'arraybuffer' as const },
      )
      const person = await service.client.get('/v1/constituent-feedback', {
        ...headers(),
        params: { personId },
      })

      expect(report.status).toBe(200)
      expect(report.data.denominators.confirmed).toBe(1)
      expect(report.data.memos).toEqual([
        expect.objectContaining({
          id: recorded.data.id,
          issues: [],
          extractionStatus: 'extracted',
        }),
      ])
      expect(exported.status).toBe(200)
      const csv = Buffer.from(exported.data as ArrayBuffer).toString('utf-8')
      expect(csv).toContain('Rosa wants weekly compost pickup.')
      expect(csv).not.toContain(COMPOST.issueLabel)
      expect(person.status).toBe(200)
      expect(person.data.feedback).toEqual([
        expect.objectContaining({ id: recorded.data.id, issues: [] }),
      ])
    })

    // A Skip tapped again after its response was lost finds no issues left
    // to set aside, and must not empty the proposal the first one kept.
    it('keeps the proposal across a repeated skip', async () => {
      const recorded = await capture('Rosa wants weekly compost pickup.')
      await skip(recorded.data.id)

      const again = await skip(recorded.data.id)

      expect(again.status).toBe(200)
      expect(await proposal(recorded.data.id)).toEqual([
        expect.objectContaining({ position: 0, ...COMPOST }),
      ])
    })

    // The drawer's dismiss is a skip, and one racing a "Looks right" can
    // land after it. The person's confirmation stands.
    it('leaves a memo that is already confirmed as it was', async () => {
      const recorded = await capture('Rosa wants weekly compost pickup.')
      const confirmed = await service.client.patch(
        `/v1/constituent-feedback/${recorded.data.id}/confirm`,
        {
          issues: [
            {
              issueLabel: 'Compost pickup',
              stance: 'supports',
              desiredOutcome: 'Weekly',
              fromIssueId: recorded.data.extraction.issues[0].id,
            },
          ],
        },
        headers(),
      )
      expect(confirmed.status).toBe(200)

      const skipped = await skip(recorded.data.id)

      expect(skipped.status).toBe(200)
      expect(skipped.data.issues).toEqual(confirmed.data.issues)
      expect(skipped.data.confirmedAt).toBe(confirmed.data.confirmedAt)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: recorded.data.id },
        include: { issues: true },
      })
      expect(row.confirmation).toBe(ConstituentFeedbackConfirmation.reviewed)
      expect(row.issues).toEqual([
        expect.objectContaining({
          issueLabel: 'Compost pickup',
          proposedIssueLabel: COMPOST.issueLabel,
        }),
      ])
      expect(await proposal(recorded.data.id)).toEqual([])
    })

    it('refuses a skip that names issues', async () => {
      const recorded = await capture('Rosa wants weekly compost pickup.')

      const res = await skip(recorded.data.id, [
        { issueLabel: 'Compost', stance: 'supports', desiredOutcome: null },
      ])

      expect(res.status).toBe(400)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: recorded.data.id },
        include: { issues: true },
      })
      expect(row.confirmedAt).toBeNull()
      expect(row.issues).toHaveLength(1)
    })

    // A re-record brings a fresh proposal to confirm, so the old skip and
    // what it kept no longer describe this memo.
    it('is cleared, with its proposal, when the memo is re-recorded', async () => {
      const first = await capture('Rosa wants weekly compost pickup.')
      await skip(first.data.id)
      extraction = { issues: [RODENTS], confidence: 0.6 }

      const second = await capture('Actually it was about the rats.')

      expect(second.status).toBe(201)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: first.data.id },
        include: { issues: true },
      })
      expect(row.confirmedAt).toBeNull()
      expect(row.confirmation).toBeNull()
      expect(row.issues.map((issue) => issue.issueLabel)).toEqual(['Rodents'])
      expect(await proposal(first.data.id)).toEqual([])
    })
  })

  // An issue typed in by hand has no proposal behind it to keep.
  it('keeps no proposal on an issue the canvasser wrote', async () => {
    extraction = { issues: [], confidence: 0.4 }
    const recorded = await capture('Talked about the bridge.')

    const confirmed = await service.client.patch(
      `/v1/constituent-feedback/${recorded.data.id}/confirm`,
      {
        issues: [
          { issueLabel: 'Bridge repair', stance: null, desiredOutcome: null },
        ],
      },
      headers(),
    )

    expect(confirmed.status).toBe(200)
    const issue =
      await service.prisma.constituentFeedbackIssue.findFirstOrThrow({
        where: { feedbackId: recorded.data.id },
      })
    expect(issue).toEqual(
      expect.objectContaining({
        issueLabel: 'Bridge repair',
        proposedIssueLabel: null,
        proposedStance: null,
        proposedDesiredOutcome: null,
      }),
    )
  })

  // The envelope is the one key an effort has on both channels. Filing the
  // memo under it at capture is what lets a report scope to one list without
  // walking back through the call row.
  it('files a phone-bank memo under its list’s outreach envelope', async () => {
    const res = await capture('Rosa wants weekly compost pickup.')
    expect(res.status).toBe(201)

    const envelope = await service.prisma.outreach.findUniqueOrThrow({
      where: { phoneBankingListId: listId },
    })
    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.outreachId).toBe(envelope.id)
  })

  // A Win list made without a Campaign row is written with no envelope. What
  // the person said is still worth keeping; it just has no effort to sit under.
  it('captures against a list with no envelope, unlinked', async () => {
    await service.prisma.outreach.delete({
      where: { phoneBankingListId: listId },
    })

    const res = await capture('Rosa wants weekly compost pickup.')

    expect(res.status).toBe(201)
    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.outreachId).toBeNull()
  })

  // Rows written before the link existed carry none. A re-record resolves the
  // effort again, so it files such a row on the way through.
  it('files a re-recorded memo under its envelope', async () => {
    const first = await capture('First take.')
    expect(first.status).toBe(201)
    await service.prisma.constituentFeedback.update({
      where: { id: first.data.id },
      data: { outreachId: null },
    })

    const second = await capture('Second take.')
    expect(second.status).toBe(201)

    const envelope = await service.prisma.outreach.findUniqueOrThrow({
      where: { phoneBankingListId: listId },
    })
    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: first.data.id },
    })
    expect(row.outreachId).toBe(envelope.id)
  })

  // A re-record REPLACES the issues, so the confirmation the old ones earned
  // is void. Leaving `confirmedAt` set would hand reporting a model guess
  // wearing a human's signature.
  it('clears a prior confirmation when the memo is re-recorded', async () => {
    const first = await capture('Rosa wants weekly compost pickup.')
    const id = first.data.id

    const confirmed = await service.client.patch(
      `/v1/constituent-feedback/${id}/confirm`,
      {
        issues: [
          {
            issueLabel: 'Compost collection',
            stance: 'supports',
            desiredOutcome: 'Weekly pickup',
            fromIssueId: first.data.extraction.issues[0].id,
          },
        ],
      },
      headers(),
    )
    expect(confirmed.status).toBe(200)
    expect(confirmed.data.confirmedAt).not.toBeNull()

    extraction = {
      issues: [
        { issueLabel: 'Rodents', stance: 'opposes', desiredOutcome: null },
      ],
      confidence: 0.6,
    }
    const second = await capture('Actually it was about the rats.')
    expect(second.status).toBe(201)

    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id },
      include: { issues: true },
    })
    expect(row.confirmedAt).toBeNull()
    expect(row.issues.map((issue) => issue.issueLabel)).toEqual(['Rodents'])
  })

  // The client cannot be relied on to re-send the same replay key: the phone
  // panel keys its form on personId, so a tab switch mints a fresh uuid. One
  // memo per interaction is the real invariant, so a fresh key must update
  // the existing row rather than collide on `phoneBankingInteractionId`.
  it('re-records onto the same row even under a fresh replay key', async () => {
    const first = await capture('First take.')
    expect(first.status).toBe(201)

    const second = await capture('Second take.', randomUUID())

    expect(second.status).toBe(201)
    expect(second.data.id).toBe(first.data.id)

    const rows = await service.prisma.constituentFeedback.findMany({
      where: { organizationSlug: eoSlug },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.transcript).toBe('Second take.')
  })

  // The model is told to answer short and nearly always does, but nothing
  // makes it. The response schema caps these two, and the interceptor
  // enforces that cap on the way out — so an unclamped overlong string would
  // save the row and then 500 the request that saved it, leaving the caller
  // looking at a failure for a memo that is safely on disk.
  it('keeps an overlong proposal instead of failing the capture', async () => {
    extraction = {
      issues: [
        {
          issueLabel: 'x'.repeat(
            CONSTITUENT_FEEDBACK_ISSUE_LABEL_MAX_LENGTH + 50,
          ),
          stance: 'mixed',
          desiredOutcome: 'y'.repeat(
            CONSTITUENT_FEEDBACK_DESIRED_OUTCOME_MAX_LENGTH + 500,
          ),
        },
      ],
      confidence: 0.5,
    }

    const res = await capture('A very long answer.')

    expect(res.status).toBe(201)
    expect(res.data.extraction?.issues[0].issueLabel).toHaveLength(
      CONSTITUENT_FEEDBACK_ISSUE_LABEL_MAX_LENGTH,
    )
    expect(res.data.extraction?.issues[0].desiredOutcome).toHaveLength(
      CONSTITUENT_FEEDBACK_DESIRED_OUTCOME_MAX_LENGTH,
    )
  })

  it('lists a person’s feedback for the org that recorded it', async () => {
    await capture('Rosa wants weekly compost pickup.')

    const res = await service.client.get('/v1/constituent-feedback', {
      ...headers(),
      params: { personId },
    })

    expect(res.status).toBe(200)
    expect(res.data.feedback).toHaveLength(1)
    expect(res.data.feedback[0]?.issues).toEqual([
      { id: expect.any(String), position: 0, ...COMPOST },
    ])
    const envelope = await service.prisma.outreach.findUniqueOrThrow({
      where: { phoneBankingListId: listId },
    })
    expect(res.data.feedback[0]?.outreachId).toBe(envelope.id)
  })

  // The question is denormalized onto the row precisely because the effort's
  // own copy can be edited later. `extract()` always reads the current one, so
  // a stale copy here would leave the row claiming a prompt nothing ran with.
  it('re-reads the effort question when the memo is re-recorded', async () => {
    const first = await capture('Rosa wants weekly compost pickup.')
    expect(first.status).toBe(201)

    await service.prisma.phoneBankingList.update({
      where: { id: listId },
      data: { communityInputQuestion: 'Should we expand the compost pilot?' },
    })

    const second = await capture('Still about compost, but the wider pilot.')
    expect(second.status).toBe(201)

    const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
      where: { id: first.data.id },
    })
    expect(row.effortQuestion).toBe('Should we expand the compost pilot?')
  })

  // The phone arm's own scope, mirroring the door's. `resolvePhoneBankCall`
  // finds the entry through `list: { organizationSlug }`; without it, another
  // org's entry resolves and its call is written into this org's record.
  it('refuses an entry from another org', async () => {
    const otherSlug = `eo-pbother-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`
    await service.prisma.organization.create({
      data: {
        slug: otherSlug,
        ownerId: service.user.id,
        overrideDistrictId: DISTRICT_ID,
      },
    })
    await service.prisma.electedOffice.create({
      data: { userId: service.user.id, organizationSlug: otherSlug },
    })
    const otherFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: otherSlug, name: 'Their constituents' },
    })

    // The SAME person, called on both orgs' lists. Anything less and the
    // interaction lookup would do the rejecting and the org scope would never
    // be reached — the mistake the door's version of this test started with.
    const theirList = await service.client.post(
      '/v1/phone-banking/serve/lists',
      {
        name: 'Their calls',
        script: 'Calling from another office.',
        sheetCount: 1,
        voterFileFilterId: otherFilter.id,
        purpose: 'community_input',
        communityInputQuestion: 'Theirs, and private',
      },
      { headers: { 'x-organization-slug': otherSlug } },
    )
    expect(theirList.status).toBe(201)

    const theirEntry =
      await service.prisma.phoneBankingListEntry.findFirstOrThrow({
        where: { phoneBankingListId: theirList.data.id },
      })
    const theirCall = await service.client.post(
      `/v1/phone-banking/lists/${theirList.data.id}/calls`,
      {
        entryId: theirEntry.id,
        outcome: 'answered',
        personId,
        followUp: 'yes',
      },
      { headers: { 'x-organization-slug': otherSlug } },
    )
    expect(theirCall.status).toBe(201)

    const res = await service.client.post(
      '/v1/constituent-feedback',
      {
        channel: 'phone_bank',
        entryId: theirEntry.id,
        personId,
        clientKey: randomUUID(),
        transcript: 'Should not be readable from here.',
        captureMethod: 'dictation',
      },
      { ...headers(), validateStatus: () => true },
    )

    expect(res.status).toBe(404)
    const rows = await service.prisma.constituentFeedback.findMany({
      where: { organizationSlug: eoSlug },
    })
    expect(rows).toHaveLength(0)
  })

  // A volunteer reaches a call only through an assignment on its effort, and a
  // list with no envelope has no effort to be assigned to.
  it('refuses a volunteer a call that belongs to no effort', async () => {
    await service.prisma.outreach.delete({
      where: { phoneBankingListId: listId },
    })
    const volunteer = await createVolunteer(eoSlug)

    const res = await service.client.post(
      '/v1/constituent-feedback',
      {
        channel: 'phone_bank',
        entryId,
        personId,
        clientKey: randomUUID(),
        transcript: 'Rosa wants weekly compost pickup.',
        captureMethod: 'dictation',
      },
      volunteer.config,
    )

    expect(res.status).toBe(404)
    const rows = await service.prisma.constituentFeedback.findMany({
      where: { organizationSlug: eoSlug },
    })
    expect(rows).toHaveLength(0)
  })

  describe('the rollout flag', () => {
    it('admits a Serve org when issue-capture is on', async () => {
      const flags = onlyFlagOn('issue-capture')

      const res = await capture('Rosa wants weekly compost pickup.')

      expect(res.status).toBe(201)
      expect(flagsAskedFor(flags)).toEqual(['issue-capture'])
    })

    // The code is what tells a phone holding the memo to keep it.
    it('404s a Serve org, naming the flag, when issue-capture is off', async () => {
      onlyFlagOn('some-other-flag')

      const res = await capture('Rosa wants weekly compost pickup.')

      expect(res.status).toBe(404)
      expect(res.data.errorCode).toBe(ISSUE_CAPTURE_OFF_ERROR_CODE)
    })
  })

  // The door arm files the memo under the knock row's own envelope and reads
  // the question from that envelope's turf, falling back to the stop target's
  // turf for a knock written before the row kept its envelope. The stop
  // target lookup is scoped by `stop.turf.voterFileFilter.organizationSlug`,
  // so another org's stop target never resolves and its question never
  // reaches this org's record.
  describe('the door-knock channel', () => {
    // Builds a turf carrying `question`, one stop with one target on it, and
    // a knock recorded against a fresh client key.
    const seedKnock = async (
      orgSlug: string,
      question: string | null,
      // Shared deliberately by the cross-org case: `resolveKnock` also
      // filters on the knock's own personId, so two orgs holding DIFFERENT
      // people would be rejected by that filter and the org scope would
      // never be exercised at all.
      knockPersonId = randomUUID(),
    ) => {
      const filter = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: orgSlug, name: `audience ${orgSlug}` },
      })
      const turf = await service.prisma.doorKnockingTurf.create({
        data: {
          voterFileFilterId: filter.id,
          name: 'Turf A',
          color: '#ff0000',
          geoPoly: GEO_POLY,
          ...(question === null ? {} : { communityInputQuestion: question }),
        },
      })
      const envelope = await service.prisma.outreach.create({
        data: {
          organizationSlug: orgSlug,
          outreachType: OutreachType.nativeDoorKnocking,
          doorKnockingTurfId: turf.id,
        },
      })
      await service.prisma.doorKnockingRoute.create({
        data: {
          doorKnockingTurfId: turf.id,
          mode: DoorKnockingMode.walk,
          loop: false,
          totalSeconds: 100,
          totalMeters: 100,
          credits: 1,
        },
      })
      const stop = await service.prisma.doorKnockingStop.create({
        data: {
          doorKnockingTurfId: turf.id,
          seq: 1,
          lat: 0,
          lng: 0,
          displayAddress: '123 Main St',
          legSeconds: 1,
          legMeters: 1,
        },
      })
      const target = await service.prisma.doorKnockingStopTarget.create({
        data: {
          doorKnockingStopId: stop.id,
          personId: knockPersonId,
          addressKey: 'key-1',
          name: 'Dorian Fen',
        },
      })
      const knockClientKey = randomUUID()
      await service.prisma.contactInteractionDoorKnock.create({
        data: {
          organizationSlug: orgSlug,
          personId: knockPersonId,
          occurredAt: new Date(),
          outcome: DoorKnockOutcome.answered,
          sourceId: knockClientKey,
          actorUserId: service.user.id,
        },
      })
      return {
        knockClientKey,
        stopTargetId: target.id,
        knockPersonId,
        outreachId: envelope.id,
      }
    }

    const captureKnock = (
      body: { knockClientKey: string; stopTargetId: number },
      slug = eoSlug,
    ) =>
      service.client.post(
        '/v1/constituent-feedback',
        {
          channel: 'door_knock',
          knockClientKey: body.knockClientKey,
          stopTargetId: body.stopTargetId,
          clientKey: body.knockClientKey,
          transcript: 'Dorian is against the cameras.',
          captureMethod: 'dictation',
        },
        {
          headers: { 'x-organization-slug': slug },
          validateStatus: () => true,
        },
      )

    it('captures a memo against the knock and its turf question', async () => {
      const seeded = await seedKnock(eoSlug, 'How do you feel about compost?')

      const res = await captureKnock(seeded)

      expect(res.status).toBe(201)
      expect(res.data.personId).toBe(seeded.knockPersonId)
      expect(res.data.extraction).toEqual({
        issues: [{ id: expect.any(String), position: 0, ...COMPOST }],
      })

      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(row.channel).toBe('door_knock')
      expect(row.doorKnockInteractionId).not.toBeNull()
      expect(row.phoneBankingInteractionId).toBeNull()
      // Denormalized off the turf, so a later edit cannot rewrite the prompt
      // this extraction actually ran against.
      expect(row.effortQuestion).toBe('How do you feel about compost?')
    })

    it('files a knock memo under its turf’s outreach envelope', async () => {
      const seeded = await seedKnock(eoSlug, 'How do you feel about compost?')

      const res = await captureKnock(seeded)

      expect(res.status).toBe(201)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(row.outreachId).toBe(seeded.outreachId)
    })

    // Every turf is created with an envelope, and the knock route already
    // refuses a turf without one. A memo here would be an effort-less row on
    // a channel where that cannot legitimately happen.
    it('refuses a knock on a turf with no envelope', async () => {
      const seeded = await seedKnock(eoSlug, 'Mine')
      await service.prisma.outreach.delete({
        where: { id: seeded.outreachId },
      })

      const res = await captureKnock(seeded)

      expect(res.status).toBe(404)
      const rows = await service.prisma.constituentFeedback.findMany({
        where: { organizationSlug: eoSlug },
      })
      expect(rows).toHaveLength(0)
    })

    // The gate. A stop target belonging to another org's turf must not
    // resolve, or that org's `communityInputQuestion` would be pulled into
    // this org's record along with it.
    it('refuses a stop target from another org', async () => {
      const mine = await seedKnock(eoSlug, 'Mine')

      const otherSlug = `eo-other-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2)}`
      await service.prisma.organization.create({
        data: {
          slug: otherSlug,
          ownerId: service.user.id,
          overrideDistrictId: DISTRICT_ID,
        },
      })
      // The same constituent on both orgs' turfs, which is the case the org
      // scope exists for: every other filter in the query passes here.
      const theirs = await seedKnock(
        otherSlug,
        'Theirs, and private',
        mine.knockPersonId,
      )

      const res = await captureKnock({
        knockClientKey: mine.knockClientKey,
        stopTargetId: theirs.stopTargetId,
      })

      expect(res.status).toBe(404)
      const rows = await service.prisma.constituentFeedback.findMany({
        where: { organizationSlug: eoSlug },
      })
      expect(rows).toHaveLength(0)
    })

    // A refusal the phone drops, unlike the flag's.
    it('refuses a knock this org never recorded', async () => {
      const seeded = await seedKnock(eoSlug, 'Mine')

      const res = await captureKnock({
        knockClientKey: randomUUID(),
        stopTargetId: seeded.stopTargetId,
      })

      expect(res.status).toBe(404)
      expect(res.data).not.toHaveProperty('errorCode')
    })

    // A turf with no question still captures: the memo is the record worth
    // keeping, and the question is context the extraction can do without.
    it('captures against a turf that asks nothing', async () => {
      const seeded = await seedKnock(eoSlug, null)

      const res = await captureKnock(seeded)

      expect(res.status).toBe(201)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(row.effortQuestion).toBeNull()
    })

    // The knock row carries the envelope it was written under, resolved
    // server-side from its own stop target. `stopTargetId` on the memo is
    // whatever the client sent, and a person can sit in two turfs, so the
    // knock's own envelope is the one the memo belongs to.
    it('files the memo under the knock’s own envelope over the stop target’s', async () => {
      const seeded = await seedKnock(eoSlug, 'The stop target’s question')
      const other = await seedKnock(eoSlug, 'The knock’s own question')
      await service.prisma.contactInteractionDoorKnock.update({
        where: {
          organizationSlug_sourceId: {
            organizationSlug: eoSlug,
            sourceId: seeded.knockClientKey,
          },
        },
        data: { outreachId: other.outreachId },
      })

      const res = await captureKnock(seeded)

      expect(res.status).toBe(201)
      const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(row.outreachId).toBe(other.outreachId)
      expect(row.effortQuestion).toBe('The knock’s own question')
    })

    // The same module serves a candidate's campaign org. Which product a
    // request belongs to is read off the slug, as every other Win/Serve split
    // in gp-api reads it, and it decides which rollout flag gates the request.
    describe('on a Win campaign org', () => {
      let winSlug: string

      beforeEach(async () => {
        winSlug = `campaign-cf-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}`
        await service.prisma.organization.create({
          data: {
            slug: winSlug,
            ownerId: service.user.id,
            overrideDistrictId: DISTRICT_ID,
          },
        })
        await service.prisma.campaign.create({
          data: {
            userId: service.user.id,
            slug: winSlug,
            organizationSlug: winSlug,
            isPro: true,
          },
        })
      })

      const ownerHeaders = () => ({
        headers: { 'x-organization-slug': winSlug },
        validateStatus: () => true,
      })

      const knockMemoBody = (knock: {
        knockClientKey: string
        stopTargetId: number
      }) => ({
        channel: 'door_knock',
        knockClientKey: knock.knockClientKey,
        stopTargetId: knock.stopTargetId,
        clientKey: knock.knockClientKey,
        transcript: 'She wants the bond spent on the roads.',
        captureMethod: 'dictation',
      })

      const CONFIRMED = {
        issues: [
          {
            issueLabel: 'Road bond',
            stance: 'supports',
            desiredOutcome: 'Spend it on the roads',
          },
        ],
      }

      it('records and confirms a memo for the candidate', async () => {
        const seeded = await seedKnock(
          winSlug,
          'How do you feel about the bond?',
        )

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          ownerHeaders(),
        )
        expect(res.status).toBe(201)

        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${res.data.id}/confirm`,
          CONFIRMED,
          ownerHeaders(),
        )
        expect(confirmed.status).toBe(200)
        expect(confirmed.data.confirmedAt).not.toBeNull()
        expect(confirmed.data.outreachId).toBe(seeded.outreachId)
      })

      // A volunteer is who walks most Win turfs, so the two writes carry
      // @AllowVolunteer(), like the knock route they follow, and the same
      // assignment rule: only on an effort they were handed.
      it('lets an assigned volunteer record and confirm a memo', async () => {
        const volunteer = await createVolunteer(winSlug)
        const seeded = await seedKnock(winSlug, null)
        await assign(winSlug, seeded.outreachId, volunteer.user.id)

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          volunteer.config,
        )
        expect(res.status).toBe(201)
        const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
          where: { id: res.data.id },
        })
        expect(row.actorUserId).toBe(volunteer.user.id)

        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${res.data.id}/confirm`,
          CONFIRMED,
          volunteer.config,
        )
        expect(confirmed.status).toBe(200)
      })

      // 404 rather than 403, as on the knock route: a volunteer probing a
      // teammate's turf learns nothing about whether it exists.
      it('refuses a volunteer not assigned to the effort on both writes', async () => {
        const volunteer = await createVolunteer(winSlug)
        const seeded = await seedKnock(winSlug, null)
        const recorded = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          ownerHeaders(),
        )
        expect(recorded.status).toBe(201)

        const captured = await service.client.post(
          '/v1/constituent-feedback',
          { ...knockMemoBody(seeded), transcript: 'Not my turf.' },
          volunteer.config,
        )
        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${recorded.data.id}/confirm`,
          CONFIRMED,
          volunteer.config,
        )

        expect(captured.status).toBe(404)
        expect(confirmed.status).toBe(404)
        const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
          where: { id: recorded.data.id },
        })
        expect(row.transcript).toBe('She wants the bond spent on the roads.')
        expect(row.confirmedAt).toBeNull()
      })

      // A confirmation is the recorder's word on their own conversation, and
      // so is a skip: a teammate on the same turf gets a 404 for either.
      it('refuses a volunteer a teammate’s memo on confirm or skip', async () => {
        const recorder = await createVolunteer(winSlug)
        const teammate = await createVolunteer(winSlug)
        const seeded = await seedKnock(winSlug, null)
        await assign(winSlug, seeded.outreachId, recorder.user.id)
        await assign(winSlug, seeded.outreachId, teammate.user.id)
        const recorded = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          recorder.config,
        )
        expect(recorded.status).toBe(201)

        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${recorded.data.id}/confirm`,
          CONFIRMED,
          teammate.config,
        )
        const skipped = await service.client.patch(
          `/v1/constituent-feedback/${recorded.data.id}/confirm`,
          { issues: [], skipped: true },
          teammate.config,
        )

        expect(confirmed.status).toBe(404)
        expect(skipped.status).toBe(404)
        const row = await service.prisma.constituentFeedback.findUniqueOrThrow({
          where: { id: recorded.data.id },
        })
        expect(row.confirmedAt).toBeNull()

        const byOwner = await service.client.patch(
          `/v1/constituent-feedback/${recorded.data.id}/confirm`,
          CONFIRMED,
          ownerHeaders(),
        )
        expect(byOwner.status).toBe(200)
      })

      // Reading a person's memos is reading the CRM, which stays manager+.
      it('refuses a volunteer the person read', async () => {
        const volunteer = await createVolunteer(winSlug)
        const seeded = await seedKnock(winSlug, null)

        const res = await service.client.get('/v1/constituent-feedback', {
          ...volunteer.config,
          params: { personId: seeded.knockPersonId },
        })

        expect(res.status).toBe(403)
      })

      it('admits a Win org when issue-capture is on', async () => {
        const flags = onlyFlagOn('issue-capture')
        const volunteer = await createVolunteer(winSlug)
        const seeded = await seedKnock(winSlug, null)
        await assign(winSlug, seeded.outreachId, volunteer.user.id)

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          volunteer.config,
        )
        expect(res.status).toBe(201)
        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${res.data.id}/confirm`,
          CONFIRMED,
          volunteer.config,
        )
        expect(confirmed.status).toBe(200)

        expect(flagsAskedFor(flags)).toEqual(['issue-capture', 'issue-capture'])
      })

      it('404s a Win org when issue-capture is off', async () => {
        onlyFlagOn('some-other-flag')
        const seeded = await seedKnock(winSlug, null)

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          ownerHeaders(),
        )

        expect(res.status).toBe(404)
      })

      // The rollout is the org's. Amplitude buckets by user id, so a flag
      // asked of the volunteer would split a candidate from the people
      // walking their turfs.
      it('admits a volunteer on an org whose owner has issue-capture', async () => {
        const volunteer = await createVolunteer(winSlug)
        const flags = issueCaptureOnlyFor(service.user.id)
        const seeded = await seedKnock(winSlug, null)
        await assign(winSlug, seeded.outreachId, volunteer.user.id)

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          volunteer.config,
        )
        expect(res.status).toBe(201)
        const confirmed = await service.client.patch(
          `/v1/constituent-feedback/${res.data.id}/confirm`,
          CONFIRMED,
          volunteer.config,
        )
        expect(confirmed.status).toBe(200)

        expect(flags.mock.calls.map(([params]) => params.user)).toEqual([
          service.user.id,
          service.user.id,
        ])
      })

      it('404s a volunteer on an org whose owner lacks issue-capture', async () => {
        const volunteer = await createVolunteer(winSlug)
        issueCaptureOnlyFor(volunteer.user.id)
        const seeded = await seedKnock(winSlug, null)
        await assign(winSlug, seeded.outreachId, volunteer.user.id)

        const res = await service.client.post(
          '/v1/constituent-feedback',
          knockMemoBody(seeded),
          volunteer.config,
        )
        const uploadUrl = await service.client.post(
          '/v1/constituent-feedback/audio-upload-url',
          { clientKey: randomUUID(), contentType: 'audio/webm;codecs=opus' },
          volunteer.config,
        )

        expect(res.status).toBe(404)
        expect(uploadUrl.status).toBe(404)
        const rows = await service.prisma.constituentFeedback.findMany({
          where: { organizationSlug: winSlug },
        })
        expect(rows).toHaveLength(0)
      })
    })
  })
})
