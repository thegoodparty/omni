import { useTestService } from '@/test-service'
import {
  EVENT_LOOP_REPLAY_PROBE_PATH,
  measureEventLoopReplay,
} from '@/shared/test-utils/eventLoopReplay'
import { HttpStatus } from '@nestjs/common'
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from 'vitest'
import { v7 as uuidv7 } from 'uuid'
import type {
  PriorityReadStatus,
  PriorityResults,
} from '@goodparty_org/contracts'
import {
  CensusTractNameSource,
  ContactStatusField,
  DoorKnockOutcome,
  ManagedCivicPanelStatus,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
  Prisma,
  PriorityAnswerCode,
  PriorityAnswerSource,
  PrioritySource,
  SynthesisRunStatus,
  SynthesisScope,
} from '@/generated/prisma'
import { ContactsService } from '@/contacts/services/contacts.service'
import { CensusTractNameService } from '@/contacts/services/censusTractName.service'
import { StatsService } from '@/peopleDb/services/stats.service'
import { FeaturesService } from '@/features/services/features.service'
import { LlmService } from '@/llm/services/llm.service'
import { RESULTS_SUMMARY_SYSTEM_PROMPT } from '@/priorities/services/priorityResultsSummary.service'
import { seedTurfEffort } from '@/constituentFeedback/tests/issueCaptureFixtures'
import {
  ACS_COUNT_KEYS,
  type AcsCounts,
} from '@/peopleDb/databricks/districtCensusSql.util'
import type {
  DistrictCell,
  PersonAnswer,
} from '@/peopleDb/databricks/districtCensusSql.util'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
  type ReadInputs,
} from './services/censusComposition'

const service = useTestService({ jobs: true })

let eoId: string
let eoOrgSlug: string
let priorityId: string

const headers = () => ({ headers: { 'x-organization-slug': eoOrgSlug } })

const getResults = (id = priorityId) =>
  service.client.get<PriorityResults>(`/v1/priorities/${id}/results`, headers())

const getReadStatus = (id = priorityId) =>
  service.client.get<PriorityReadStatus>(
    `/v1/priorities/${id}/read-status`,
    headers(),
  )

// The read is computed in the background: a view finds it stale and queues
// its refresh, and the next view, once that ran, has it.
const viewed = async <T>(view: () => Promise<T>): Promise<T> => {
  await view()
  await service.jobs.settle()
  return view()
}

// The results page waits on two background jobs: the read, then the
// warehouse counts it needs from the read (theme cells, the tracts of each
// area), which a view queues once the read is in.
const results = async (id = priorityId) =>
  viewed(async () => {
    await getResults(id)
    await service.jobs.settle()
    return getResults(id)
  })

const readStatus = (id = priorityId) => viewed(() => getReadStatus(id))

let summaryModel: MockInstance<LlmService['jsonCompletion']>

// The results summary job's model: says what the top answer was, so a test
// can tell which answer the phrase was written for. Any other call goes on
// to the real client.
const mockSummaryModel = () => {
  const llm = service.app.get(LlmService)
  const real = llm.jsonCompletion.bind(llm)
  return vi.spyOn(llm, 'jsonCompletion').mockImplementation(async (options) => {
    if (options.messages[0]?.content !== RESULTS_SUMMARY_SYSTEM_PROMPT) {
      return real(options)
    }
    const prompt = String(options.messages[1]?.content)
    const top = /The top answer or theme: """(.*)"""/.exec(prompt)?.[1]
    return {
      object: options.schema.parse({
        summary: `Most said ${top}.`,
        topPhrase: `chose ${top?.toLowerCase()}.`,
      }),
      tokens: 0,
    } as Awaited<ReturnType<LlmService['jsonCompletion']>>
  })
}

let readInputs: MockInstance<CensusCompositionSource['readInputs']>

// A district of 800 people 35 to 44 and 200 aged 65 and over. Whoever is
// in `older` answered from the older band, everyone else from the younger.
const OLDER = new Set<string>()
const FRAME: ReadInputs['frame'] = [
  { count: 800, values: { age: '35to44' } },
  { count: 200, values: { age: '65plus' } },
]
const inputsOf = (answers: PersonAnswer[]): ReadInputs => {
  const cell = (band: string, people: PersonAnswer[]) => ({
    answers: people.length,
    values: { age: band },
  })
  return {
    frame: FRAME,
    answers: [
      cell(
        '35to44',
        answers.filter(({ personId }) => !OLDER.has(personId)),
      ),
      cell(
        '65plus',
        answers.filter(({ personId }) => OLDER.has(personId)),
      ),
    ].filter((c) => c.answers > 0),
    raceNameable: false,
  }
}

const code = async (
  outreachId: number,
  people: string[],
  answer: PriorityAnswerCode = PriorityAnswerCode.yes,
) =>
  service.prisma.priorityAnswer.createMany({
    data: people.map((personId) => ({
      organizationSlug: eoOrgSlug,
      outreachId,
      personId,
      source: PriorityAnswerSource.text,
      sourceId: `${outreachId}:${personId}`,
      code: answer,
      model: 'claude-test',
      codedAt: new Date(),
    })),
  })

// A send whose respondents all answered yes, the first `older` of them from
// the older band.
const createCodedSend = async (respondentCount: number, older: number) => {
  const send = await createTextSend(respondentCount, 0)
  send.respondents.slice(0, older).forEach((id) => OLDER.add(id))
  await code(send.outreach.id, send.respondents)
  return send
}

const createTextSend = async (
  respondentCount: number,
  silentCount: number,
  overrides: { priorityId?: string | null; status?: OutreachStatus } = {},
) => {
  const outreach = await service.prisma.outreach.create({
    data: {
      outreachType: OutreachType.text,
      organizationSlug: eoOrgSlug,
      campaignId: null,
      status: overrides.status ?? OutreachStatus.completed,
      name: 'Flooding: homeowners',
      priorityId:
        overrides.priorityId === undefined ? priorityId : overrides.priorityId,
    },
  })
  const respondents = Array.from({ length: respondentCount }, () => uuidv7())
  const silent = Array.from({ length: silentCount }, () => uuidv7())
  await service.prisma.contactInteractionText.createMany({
    data: [
      ...respondents.map((personId) => ({
        organizationSlug: eoOrgSlug,
        personId,
        outreachId: outreach.id,
        occurredAt: new Date(),
        respondedAt: new Date(),
      })),
      ...silent.map((personId) => ({
        organizationSlug: eoOrgSlug,
        personId,
        outreachId: outreach.id,
        occurredAt: new Date(),
      })),
    ],
  })
  await service.prisma.pollIndividualMessage.createMany({
    data: respondents.map((personId) => ({
      id: uuidv7(),
      personId,
      outreachId: outreach.id,
      electedOfficeId: eoId,
      sender: PollIndividualMessageSender.CONSTITUENT,
      sentAt: new Date(),
      content: 'Yes, the drain backs up.',
      isOptOut: false,
    })),
  })
  return { outreach, respondents }
}

beforeEach(async () => {
  OLDER.clear()
  eoId = uuidv7()
  eoOrgSlug = `eo-${eoId}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { id: eoId, userId: service.user.id, organizationSlug: eoOrgSlug },
  })
  priorityId = (
    await service.prisma.priority.create({
      data: {
        electedOfficeId: eoId,
        title: 'Oak Street flooding',
        description: 'Drains back up into homes.',
        source: PrioritySource.user_stated,
      },
    })
  ).id
  vi.spyOn(
    service.app.get(ContactsService),
    'resolveEligibleDistrict',
  ).mockResolvedValue({ districtId: 'd-1', dataset: { base: 'voters' } })
  readInputs = vi
    .spyOn(
      service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
      'readInputs',
    )
    .mockClear()
    .mockImplementation(async ({ answers }) => inputsOf(answers))
  vi.spyOn(
    service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
    'placeBubbles',
  ).mockResolvedValue([])
  summaryModel = mockSummaryModel()
})

describe('GET /v1/priorities/:id/results', () => {
  it("pools a priority's sends into reach, respondents and their places", async () => {
    const { respondents } = await createTextSend(12, 8)
    await service.prisma.contactCurrentStatus.create({
      data: {
        organizationSlug: eoOrgSlug,
        personId: respondents[0]!,
        field: ContactStatusField.civic_panel,
        value: 'member',
      },
    })

    const res = await results()

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.sends).toEqual([
      expect.objectContaining({ channel: 'text', reached: 20, responded: 12 }),
    ])
    expect(res.data.respondents).toEqual({
      total: 12,
      byChannel: { text: 12, phoneBanking: 0, doorKnocking: 0 },
      joinedCivicPanel: 1,
    })
    // Nobody's answer is coded yet: no group has been heard.
    expect(res.data.readStatus).toEqual({
      answers: 12,
      checkOut: true,
      needed: 18,
      groupsHeard: 0,
      groupsTotal: 2,
      groupsNext: 2,
      representativeAnswers: 0,
      representativeNeeded: 15,
      good: false,
      status: 'tooEarly',
      underrepresented: ['age35to44', 'age65plus'],
      unheard: ['age35to44', 'age65plus'],
      signal: null,
    })
  })

  it('reads the status off the coded answers counted per group', async () => {
    await createCodedSend(16, 4)

    const res = await results()

    expect(res.data.readStatus).toMatchObject({
      answers: 16,
      checkOut: true,
      needed: 16,
      groupsHeard: 2,
      good: true,
      status: 'representative',
    })
    expect(readInputs).toHaveBeenCalledWith({
      districtId: 'd-1',
      dataset: { base: 'voters' },
      answers: expect.arrayContaining([expect.objectContaining({ yes: 1 })]),
    })
  })

  it("compares the read's groups in the answers with the district", async () => {
    await createCodedSend(12, 4)

    const res = await results()

    expect(res.data.groups).toEqual([
      {
        group: 'age35to44',
        districtShare: expect.closeTo(0.8),
        answerShare: expect.closeTo(8 / 12),
        answers: 8,
        answersTotal: 12,
      },
      {
        group: 'age65plus',
        districtShare: expect.closeTo(0.2),
        answerShare: expect.closeTo(4 / 12),
        answers: 4,
        answersTotal: 12,
      },
    ])
  })

  it('has no groups to compare when the district cannot be read, not an error', async () => {
    readInputs.mockResolvedValue(null)
    await createCodedSend(12, 4)

    const res = await results()

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.groups).toEqual([])
  })

  it('does not count a reply that was only STOP as hearing from someone', async () => {
    const { outreach } = await createTextSend(3, 0)
    const optedOut = uuidv7()
    await service.prisma.contactInteractionText.create({
      data: {
        organizationSlug: eoOrgSlug,
        personId: optedOut,
        outreachId: outreach.id,
        occurredAt: new Date(),
        respondedAt: new Date(),
        optedOutAt: new Date(),
      },
    })
    await service.prisma.pollIndividualMessage.create({
      data: {
        id: uuidv7(),
        personId: optedOut,
        outreachId: outreach.id,
        electedOfficeId: eoId,
        sender: PollIndividualMessageSender.CONSTITUENT,
        sentAt: new Date(),
        content: 'STOP',
        isOptOut: true,
      },
    })

    const res = await results()

    expect(res.data.sends[0]).toMatchObject({ reached: 4, responded: 3 })
    expect(res.data.respondents.total).toBe(3)
  })

  it('counts a person who answered two texts once on that channel', async () => {
    const { respondents } = await createTextSend(3, 0)
    const second = await createTextSend(2, 0)
    await service.prisma.pollIndividualMessage.create({
      data: {
        id: uuidv7(),
        personId: respondents[0]!,
        outreachId: second.outreach.id,
        electedOfficeId: eoId,
        sender: PollIndividualMessageSender.CONSTITUENT,
        sentAt: new Date(),
        content: 'Still flooding.',
        isOptOut: false,
      },
    })

    const res = await results()

    expect(res.data.respondents.total).toBe(5)
    expect(res.data.respondents.byChannel.text).toBe(5)
  })

  describe('summarizing', () => {
    const run = (status: SynthesisRunStatus) =>
      service.prisma.feedbackSynthesisRun.create({
        data: {
          organizationSlug: eoOrgSlug,
          scope: SynthesisScope.priority,
          priorityId,
          status,
          conversations: 5,
          memos: 5,
          confirmed: 5,
          engine: 'test',
        },
      })

    it('reads as summarizing before the first run, once enough people answered', async () => {
      await createTextSend(5, 0)

      const res = await results()

      expect(res.data.themes).toEqual([])
      expect(res.data.summarizing).toBe(true)
    })

    it('is not summarizing with too few answers for themes', async () => {
      await createTextSend(4, 0)

      expect((await results()).data.summarizing).toBe(false)
    })

    it('reads as summarizing while a run is in flight', async () => {
      await createTextSend(5, 0)
      await run(SynthesisRunStatus.running)

      expect((await results()).data.summarizing).toBe(true)
    })

    it('stops summarizing once a run failed, so it never waits forever', async () => {
      await createTextSend(5, 0)
      await run(SynthesisRunStatus.failed)

      expect((await results()).data.summarizing).toBe(false)
    })

    it('stops summarizing once a run completed', async () => {
      await createTextSend(5, 0)
      await run(SynthesisRunStatus.completed)

      expect((await results()).data.summarizing).toBe(false)
    })
  })

  describe('themes', () => {
    let themeCells: MockInstance<CensusCompositionSource['themeCells']>

    // Each theme's people by age band, from OLDER, the way the warehouse
    // counts them.
    beforeEach(() => {
      themeCells = vi
        .spyOn(
          service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
          'themeCells',
        )
        .mockImplementation(async ({ themes }) =>
          ['35to44', '65plus'].map((band) => ({
            values: { age: band, gender: null, tract: null, race: null },
            themes: themes.map(
              (people) =>
                people.filter((id) => OLDER.has(id) === (band === '65plus'))
                  .length,
            ),
          })),
        )
      onTestFinished(() => themeCells.mockRestore())
    })

    // A completed run whose themes each hold the replies of the people
    // given, in the run's own rank order.
    const completedRun = async (
      outreachId: number,
      themes: Array<{ title: string; people: string[] }>,
    ) => {
      const replies = await service.prisma.pollIndividualMessage.findMany({
        where: { outreachId },
        select: { id: true, personId: true },
      })
      const replyOf = new Map(replies.map((r) => [r.personId, r.id]))
      const run = await service.prisma.feedbackSynthesisRun.create({
        data: {
          organizationSlug: eoOrgSlug,
          scope: SynthesisScope.priority,
          priorityId,
          status: SynthesisRunStatus.completed,
          completedAt: new Date(),
          conversations: 5,
          memos: 5,
          confirmed: 5,
          engine: 'test',
        },
      })
      for (const [index, theme] of themes.entries()) {
        await service.prisma.feedbackTheme.create({
          data: {
            runId: run.id,
            rank: index + 1,
            title: theme.title,
            summary: `${theme.title} summary`,
            details: '',
            members: {
              create: theme.people.map((personId) => ({
                textReplyId: replyOf.get(personId)!,
              })),
            },
          },
        })
      }
    }

    it('ranks themes by the people who raised them', async () => {
      const { outreach, respondents } = await createCodedSend(8, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents.slice(0, 2) },
        { title: 'Insurance', people: respondents.slice(0, 5) },
      ])

      const res = await results()

      expect(res.data.themes.map((theme) => theme.title)).toEqual([
        'Insurance',
        'Drains',
      ])
    })

    it('labels each theme by how many groups have at least 3 of its people', async () => {
      // The first 3 answered from the older band, the other 6 the younger.
      const { outreach, respondents } = await createCodedSend(9, 3)
      const older = respondents.slice(0, 3)
      const younger = respondents.slice(3)
      await completedRun(outreach.id, [
        { title: 'Every group', people: [...older, ...younger.slice(0, 3)] },
        { title: 'Half the groups', people: younger.slice(0, 5) },
        { title: 'Few voices', people: [...older.slice(0, 2), younger[0]!] },
      ])

      const res = await results()

      expect(res.status).toBe(HttpStatus.OK)
      expect(
        res.data.themes.map(({ title, voices }) => ({ title, voices })),
      ).toEqual([
        { title: 'Every group', voices: 'strong' },
        { title: 'Half the groups', voices: 'fair' },
        { title: 'Few voices', voices: 'thin' },
      ])
      expect(themeCells).toHaveBeenCalledWith({
        districtId: 'd-1',
        dataset: { base: 'voters' },
        themes: [
          expect.arrayContaining([...older, ...younger.slice(0, 3)]),
          expect.arrayContaining(younger.slice(0, 5)),
          expect.arrayContaining([...older.slice(0, 2), younger[0]]),
        ],
      })
    })

    it('never reads the warehouse on the request, and labels once counted', async () => {
      const { outreach, respondents } = await createCodedSend(9, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents },
      ])
      const beforeCounted = await getResults()

      expect(beforeCounted.data.themes[0]).not.toHaveProperty('voices')
      await service.jobs.settle()
      await getResults()
      await service.jobs.settle()
      expect(themeCells).toHaveBeenCalledTimes(1)
      themeCells.mockClear()
      const counted = await getResults()
      expect(counted.data.themes[0]).toHaveProperty('voices', 'strong')
      expect(themeCells).not.toHaveBeenCalled()
    })

    it('counts again for a new run, labelling the new themes', async () => {
      const { outreach, respondents } = await createCodedSend(9, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents },
      ])
      await results()
      await completedRun(outreach.id, [
        { title: 'Insurance', people: respondents.slice(3) },
      ])

      const res = await results()

      expect(
        res.data.themes.map(({ title, voices }) => ({ title, voices })),
      ).toEqual([{ title: 'Insurance', voices: 'fair' }])
      expect(themeCells).toHaveBeenCalledTimes(2)
    })

    it('counts again once the read moves to new answers', async () => {
      const { outreach, respondents } = await createCodedSend(9, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents },
      ])
      await results()
      expect(themeCells).toHaveBeenCalledTimes(1)
      await createCodedSend(3, 0)

      await results()

      expect(themeCells).toHaveBeenCalledTimes(2)
    })

    it('leaves the label off when the district cannot be read', async () => {
      readInputs.mockResolvedValue(null)
      const { outreach, respondents } = await createCodedSend(6, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents },
      ])

      const res = await results()

      expect(res.data.themes).toEqual([
        {
          id: expect.any(String),
          title: 'Drains',
          summary: 'Drains summary',
          people: 6,
        },
      ])
      expect(themeCells).not.toHaveBeenCalled()
    })

    it('leaves the label off when the theme counts cannot be read', async () => {
      themeCells.mockResolvedValue(null)
      const { outreach, respondents } = await createCodedSend(6, 3)
      await completedRun(outreach.id, [
        { title: 'Drains', people: respondents },
      ])

      const res = await results()

      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.themes[0]).not.toHaveProperty('voices')
    })
  })

  it("leaves out sends that are another priority's, unpaid or canceled", async () => {
    await createTextSend(3, 0, { priorityId: null })
    await createTextSend(3, 0, { status: OutreachStatus.pending_payment })
    await createTextSend(3, 0, { status: OutreachStatus.canceled })

    const res = await results()

    expect(res.data.sends).toEqual([])
    expect(res.data.respondents.total).toBe(0)
  })

  it('counts a walk by the knocks logged under it, not other knocks on the same people', async () => {
    const walk = await service.prisma.outreach.update({
      where: { id: (await seedTurfEffort(service, eoOrgSlug)).outreachId },
      data: { priorityId },
    })
    const other = await seedTurfEffort(service, eoOrgSlug)
    const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()]
    const knock = (
      personId: string,
      outreachId: number | null,
      outcome: DoorKnockOutcome,
    ) => ({
      organizationSlug: eoOrgSlug,
      personId,
      occurredAt: new Date(),
      outcome,
      outreachId,
    })
    await service.prisma.contactInteractionDoorKnock.createMany({
      data: [
        knock(a, walk.id, DoorKnockOutcome.answered),
        knock(b, walk.id, DoorKnockOutcome.not_home),
        knock(b, other.outreachId, DoorKnockOutcome.answered),
        knock(c, null, DoorKnockOutcome.answered),
      ],
    })

    const res = await results()

    expect(res.data.sends).toEqual([
      expect.objectContaining({
        channel: 'doorKnocking',
        reached: 2,
        responded: 1,
      }),
    ])
    expect(res.data.respondents.byChannel.doorKnocking).toBe(1)
  })

  it("404s on a priority this office doesn't hold", async () => {
    const res = await results(uuidv7())
    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('404s with serve-citizen-panels off', async () => {
    await createTextSend(3, 0)
    const flag = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false)
    onTestFinished(() => flag.mockRestore())

    const res = await results()

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('GET /v1/priorities/:id/results overview', () => {
  // A completed pooled run whose themes each hold the replies of the people
  // given, grouped by `answer` on a choice question.
  const completedRun = async (
    outreachId: number,
    themes: Array<{ title: string; people: string[]; answer?: string }>,
  ) => {
    const replies = await service.prisma.pollIndividualMessage.findMany({
      where: { outreachId },
      select: { id: true, personId: true },
    })
    const replyOf = new Map(replies.map((r) => [r.personId, r.id]))
    const run = await service.prisma.feedbackSynthesisRun.create({
      data: {
        organizationSlug: eoOrgSlug,
        scope: SynthesisScope.priority,
        priorityId,
        status: SynthesisRunStatus.completed,
        completedAt: new Date(),
        conversations: 5,
        memos: 5,
        confirmed: 5,
        engine: 'test',
      },
    })
    for (const [index, theme] of themes.entries()) {
      await service.prisma.feedbackTheme.create({
        data: {
          runId: run.id,
          rank: index + 1,
          title: theme.title,
          summary: `${theme.title} summary`,
          details: '',
          answer: theme.answer ?? null,
          members: {
            create: theme.people.map((personId) => ({
              textReplyId: replyOf.get(personId)!,
            })),
          },
        },
      })
    }
  }

  const overview = async () => {
    const res = await results()
    expect(res.status).toBe(HttpStatus.OK)
    return res.data.overview!
  }

  // The read status the priority page and the agents read carries the
  // overview's signal, so the two never disagree.
  const expectReadSignal = async (signal: string | null) => {
    const res = await readStatus()
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.signal).toBe(signal)
  }

  it('counts the people asked, who answered and who opted out', async () => {
    const { outreach } = await createTextSend(12, 8)
    const optedOut = uuidv7()
    await service.prisma.contactInteractionText.create({
      data: {
        organizationSlug: eoOrgSlug,
        personId: optedOut,
        outreachId: outreach.id,
        occurredAt: new Date(),
        respondedAt: new Date(),
      },
    })
    // Two STOPs from one person count as one person.
    await service.prisma.pollIndividualMessage.createMany({
      data: ['STOP', 'stop'].map((content) => ({
        id: uuidv7(),
        personId: optedOut,
        outreachId: outreach.id,
        electedOfficeId: eoId,
        sender: PollIndividualMessageSender.CONSTITUENT,
        sentAt: new Date(),
        content,
        isOptOut: true,
      })),
    })

    expect((await overview()).counts).toEqual({
      sentTo: 21,
      responded: 12,
      optedOut: 1,
    })
  })

  it('has no opt-out count when no send could carry an opt-out reply', async () => {
    await service.prisma.outreach.create({
      data: {
        outreachType: OutreachType.socialMedia,
        organizationSlug: eoOrgSlug,
        campaignId: null,
        status: OutreachStatus.completed,
        priorityId,
      },
    })

    expect((await overview()).counts).toEqual({
      sentTo: 0,
      responded: 0,
      optedOut: null,
    })
  })

  it('shows the most recent paraphrase of what was asked', async () => {
    const first = await createTextSend(2, 0)
    const second = await createTextSend(2, 0)
    await service.prisma.outreach.update({
      where: { id: first.outreach.id },
      data: { questionParaphrase: 'Should Fulshear switch providers?' },
    })
    await service.prisma.outreach.update({
      where: { id: second.outreach.id },
      data: {
        questionParaphrase:
          'Should Fulshear keep its current waste provider or switch?',
      },
    })

    expect((await overview()).question).toBe(
      'Should Fulshear keep its current waste provider or switch?',
    )
  })

  it('has no question until one is written', async () => {
    await createTextSend(2, 0)

    expect((await overview()).question).toBeNull()
  })

  it('reads a choice question clear at 60% or more, with its split', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      {
        title: 'Keep the current provider',
        people: respondents.slice(4, 16).slice(0, 9),
        answer: 'Keep current provider',
      },
      {
        title: 'Switch providers',
        people: [...respondents.slice(0, 4), ...respondents.slice(13, 15)],
        answer: 'Switch providers',
      },
    ])

    const top = await overview()

    expect(top.questionType).toBe('choice')
    expect(top.answers).toEqual([
      {
        label: 'Keep current provider',
        people: 9,
        share: expect.closeTo(0.6),
      },
      { label: 'Switch providers', people: 6, share: expect.closeTo(0.4) },
    ])
    expect(top.outcome).toEqual({
      kind: 'clear',
      headline: '60% chose keep current provider',
    })
    expect(top.summary).toBe(
      'We asked 16 residents and 16 answered. Most said Keep current provider.',
    )
    expect(top.signal).toBe('strong')
    expect(top.gaps).toEqual({
      areas: [],
      areaNames: [],
      unnamedAreas: 0,
      groups: [],
    })
  })

  it('reads a choice question split below 60%', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 9), answer: 'Keep' },
      { title: 'Switch', people: respondents.slice(9), answer: 'Switch' },
    ])

    expect((await overview()).outcome).toEqual({ kind: 'split' })
  })

  it('pools an option two groups share by its label', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 5), answer: 'Keep' },
      { title: 'Keep too', people: respondents.slice(5, 10), answer: 'keep' },
      { title: 'Switch', people: respondents.slice(10), answer: 'Switch' },
      { title: 'Trucks are loud', people: respondents.slice(0, 3) },
    ])

    expect((await overview()).answers).toEqual([
      { label: 'Keep', people: 10, share: expect.closeTo(10 / 16) },
      { label: 'Switch', people: 6, share: expect.closeTo(6 / 16) },
    ])
  })

  it('reads an open-ended question clear when a third raised one theme', async () => {
    const { outreach, respondents } = await createCodedSend(15, 4)
    await completedRun(outreach.id, [
      { title: 'Missed pickups', people: respondents.slice(0, 5) },
      { title: 'Cost', people: respondents.slice(5, 9) },
    ])

    const top = await overview()

    expect(top.questionType).toBe('open_ended')
    expect(top.answers).toEqual([])
    expect(top.outcome).toEqual({
      kind: 'clear',
      headline: '33% chose missed pickups',
    })
  })

  it('reads an open-ended question split when no theme has a third', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      { title: 'Missed pickups', people: respondents.slice(0, 5) },
      { title: 'Cost', people: respondents.slice(5, 10) },
    ])

    expect((await overview()).outcome).toEqual({ kind: 'split' })
  })

  it('has no outcome while enough answers wait for their first themes', async () => {
    await createCodedSend(16, 4)

    const top = await overview()

    expect(top.outcome).toBeNull()
    expect(top.signal).toBe('strong')
    await expectReadSignal('strong')
  })

  it('writes the summary once per run, for the answer that leads', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { questionParaphrase: 'Keep the provider or switch?' },
    })
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 12), answer: 'Keep' },
      { title: 'Switch', people: respondents.slice(12), answer: 'Switch' },
    ])

    await overview()
    await overview()

    const calls = summaryModel.mock.calls.filter(
      ([options]) =>
        options.messages[0]?.content === RESULTS_SUMMARY_SYSTEM_PROMPT,
    )
    expect(calls).toHaveLength(1)
    const prompt = String(calls[0]?.[0].messages[1]?.content)
    expect(prompt).toContain('"""Keep the provider or switch?"""')
    expect(prompt).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
  })

  it('keeps the bare answer while the summary is not written', async () => {
    summaryModel.mockRejectedValue(new Error('model down'))
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 12), answer: 'Keep' },
      { title: 'Switch', people: respondents.slice(12), answer: 'Switch' },
    ])

    await getResults()
    const { deadLetters } = await service.jobs.settle({
      allowDeadLetters: true,
    })
    const res = await getResults()

    expect(deadLetters.map(({ name }) => name)).toContain(
      'priorityResultsSummary',
    )
    expect(res.data.overview?.summary).toBeNull()
  })

  it('keeps the bare answer when the phrase was written for another', async () => {
    const { outreach, respondents } = await createCodedSend(16, 4)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 12), answer: 'Keep' },
      { title: 'Switch', people: respondents.slice(12), answer: 'Switch' },
    ])
    await overview()
    await service.prisma.feedbackSynthesisRun.updateMany({
      where: { priorityId },
      data: { topAnswerLabel: 'Switch' },
    })

    expect((await overview()).outcome).toEqual({
      kind: 'clear',
      headline: 'Keep',
    })
  })

  it('is not enough under the floor however the answers split, with no signal', async () => {
    const { outreach, respondents } = await createCodedSend(10, 3)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents, answer: 'Keep' },
    ])

    const top = await overview()

    expect(top.outcome).toEqual({ kind: 'not_enough' })
    expect(top.signal).toBeNull()
    await expectReadSignal(null)
  })

  it('reads solid signal with half the groups heard, and names who is missing', async () => {
    const { outreach, respondents } = await createCodedSend(16, 2)
    await completedRun(outreach.id, [
      { title: 'Keep', people: respondents.slice(0, 12), answer: 'Keep' },
      { title: 'Switch', people: respondents.slice(12), answer: 'Switch' },
    ])

    const top = await overview()

    // The gap never moves the outcome.
    expect(top.outcome).toEqual({ kind: 'clear', headline: '75% chose keep' })
    expect(top.signal).toBe('some')
    await expectReadSignal('some')
    expect(top.gaps).toEqual({
      areas: [],
      areaNames: [],
      unnamedAreas: 0,
      groups: ['people 65 and over'],
    })
  })

  it('reads low signal with fewer than half the groups heard', async () => {
    // Six major groups (four ages, two genders); everyone answered from one
    // cell, so two are heard.
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: [
        { count: 250, values: { age: '18to24', gender: 'female' } },
        { count: 250, values: { age: '25to34', gender: 'male' } },
        { count: 250, values: { age: '45to54', gender: 'female' } },
        { count: 250, values: { age: '65plus', gender: 'male' } },
      ],
      answers: [
        {
          answers: answers.length,
          values: { age: '18to24', gender: 'female' },
        },
      ],
      raceNameable: false,
    }))
    await createCodedSend(16, 0)

    const top = await overview()

    expect(top.signal).toBe('low')
    await expectReadSignal('low')
    expect(top.gaps.groups).toEqual([
      'men',
      'people 25 to 34',
      'people 45 to 54',
      'people 65 and over',
    ])
  })

  it('names every group still missing, not just two', async () => {
    readInputs.mockImplementation(async () => ({
      frame: ['18to24', '25to34', '45to54', '65plus'].map((age) => ({
        count: 250,
        values: { age },
      })),
      answers: [],
      raceNameable: false,
    }))
    await createTextSend(3, 0)

    expect((await overview()).gaps.groups).toEqual([
      'people 18 to 24',
      'people 25 to 34',
      'people 45 to 54',
      'people 65 and over',
    ])
  })
})

describe('GET /v1/priorities/:id/read-status', () => {
  it('is too early while a major group has no answer, and names it', async () => {
    const { outreach } = await createCodedSend(8, 0)

    const res = await readStatus()

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({
      answers: 8,
      checkOut: true,
      // The district's floor: three from the older fifth takes 15.
      needed: 15,
      groupsHeard: 1,
      groupsTotal: 2,
      groupsNext: 1,
      representativeAnswers: 8,
      representativeNeeded: 15,
      good: false,
      status: 'tooEarly',
      // The younger band has its three; only the older one is short.
      underrepresented: ['age65plus'],
      unheard: ['age65plus'],
      signal: null,
      answeredOutreachIds: [outreach.id],
    })
  })

  it('is not yet representative while a major group has fewer than three', async () => {
    const { outreach } = await createCodedSend(10, 2)

    const res = await readStatus()

    expect(res.data).toEqual({
      answers: 10,
      checkOut: true,
      needed: 15,
      groupsHeard: 1,
      groupsTotal: 2,
      groupsNext: 1,
      representativeAnswers: 10,
      representativeNeeded: 15,
      good: false,
      status: 'notYetRepresentative',
      underrepresented: ['age65plus'],
      unheard: [],
      signal: null,
      answeredOutreachIds: [outreach.id],
    })
  })

  it('is not yet representative under the floor, though every group has three', async () => {
    await createCodedSend(14, 3)

    const res = await readStatus()

    expect(res.data).toMatchObject({
      answers: 14,
      needed: 15,
      groupsHeard: 2,
      groupsTotal: 2,
      good: false,
      status: 'notYetRepresentative',
      underrepresented: [],
    })
  })

  it('is a good read once every major group has three and the floor is met', async () => {
    const { outreach } = await createCodedSend(15, 3)

    const res = await readStatus()

    expect(res.data).toEqual({
      answers: 15,
      checkOut: true,
      needed: 15,
      groupsHeard: 2,
      groupsTotal: 2,
      groupsNext: 0,
      representativeAnswers: 15,
      representativeNeeded: 15,
      good: true,
      status: 'representative',
      underrepresented: [],
      unheard: [],
      signal: 'strong',
      answeredOutreachIds: [outreach.id],
    })
  })

  it('stays a good read as answers go past what it needs', async () => {
    const { outreach } = await createCodedSend(160, 40)

    const res = await readStatus()

    expect(res.data).toEqual({
      answers: 160,
      checkOut: true,
      needed: 160,
      groupsHeard: 2,
      groupsTotal: 2,
      groupsNext: 0,
      representativeAnswers: 15,
      representativeNeeded: 15,
      good: true,
      status: 'representative',
      underrepresented: [],
      unheard: [],
      signal: 'strong',
      answeredOutreachIds: [outreach.id],
    })
  })

  it("reads each person's coded answers once, averaged, leaving out non-answers", async () => {
    const first = await createTextSend(3, 0)
    const [yes, mixed, none] = first.respondents
    await code(first.outreach.id, [yes!])
    await code(first.outreach.id, [mixed!], PriorityAnswerCode.mixed)
    await code(first.outreach.id, [none!], PriorityAnswerCode.not_an_answer)
    const second = await createTextSend(0, 0)
    await code(second.outreach.id, [yes!], PriorityAnswerCode.no)
    const elsewhere = await createTextSend(1, 0, { priorityId: null })
    await code(elsewhere.outreach.id, elsewhere.respondents)

    await readStatus()

    const answers = readInputs.mock.calls[0]?.[0].answers
    expect(answers).toHaveLength(2)
    expect(answers).toEqual(
      expect.arrayContaining([
        { personId: yes, yes: 0.5 },
        { personId: mixed, yes: 0.5 },
      ]),
    )
  })

  it('pools people across sends and channels, counting each once', async () => {
    const { respondents } = await createTextSend(6, 0)
    const second = await createTextSend(4, 0)
    await service.prisma.pollIndividualMessage.create({
      data: {
        id: uuidv7(),
        personId: respondents[0]!,
        outreachId: second.outreach.id,
        electedOfficeId: eoId,
        sender: PollIndividualMessageSender.CONSTITUENT,
        sentAt: new Date(),
        content: 'Still flooding.',
        isOptOut: false,
      },
    })

    const res = await readStatus()

    expect(res.data.answers).toBe(10)
  })

  it("leaves out another priority's answers", async () => {
    await createTextSend(9, 0, { priorityId: null })

    const res = await readStatus()

    expect(res.data).toMatchObject({ answers: 0, good: false })
  })

  it('says when a paid follow-up text goes out, until it does', async () => {
    const { outreach } = await createTextSend(3, 0)
    const followUp = await service.prisma.outreach.create({
      data: {
        organizationSlug: eoOrgSlug,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        priorityId,
        roundOneOutreachId: outreach.id,
        scheduledLocalDate: '2026-11-03',
        textCount: 250,
      },
    })

    expect((await readStatus()).data.followUp).toEqual({
      scheduledLocalDate: '2026-11-03',
      texts: 250,
    })

    await service.prisma.outreach.update({
      where: { id: followUp.id },
      data: { status: OutreachStatus.in_progress },
    })
    expect((await readStatus()).data.followUp).toBeUndefined()
    expect((await readStatus()).data.followUpSent).toBe(true)
  })

  it('treats a denied or failed follow-up as closed, never a third text', async () => {
    const { outreach } = await createTextSend(3, 0)
    await service.prisma.outreach.create({
      data: {
        organizationSlug: eoOrgSlug,
        outreachType: OutreachType.text,
        status: OutreachStatus.failed,
        priorityId,
        roundOneOutreachId: outreach.id,
        scheduledLocalDate: '2026-11-03',
        textCount: 250,
      },
    })

    const read = (await readStatus()).data
    expect(read.followUp).toBeUndefined()
    expect(read.followUpSent).toBe(true)
  })

  it('says no check is out until something has gone to residents', async () => {
    expect((await readStatus()).data.checkOut).toBeUndefined()

    await createTextSend(3, 0)

    expect((await readStatus()).data.checkOut).toBe(true)
  })

  describe('a civic panel that ran out of texts', () => {
    const exhaustedPanel = async (members: number) => {
      await service.prisma.managedCivicPanel.create({
        data: {
          organizationSlug: eoOrgSlug,
          status: ManagedCivicPanelStatus.exhausted,
          inviteMessage: 'Reply JOIN to weigh in.',
          consentVersion: 'v1',
          approvedAt: new Date(),
          goalMembers: 240,
        },
      })
      await service.prisma.contactCurrentStatus.createMany({
        data: Array.from({ length: members }, () => ({
          organizationSlug: eoOrgSlug,
          personId: uuidv7(),
          field: ContactStatusField.civic_panel,
          value: 'member',
        })),
      })
    }

    const askPanel = async (civicPanelMember: boolean) => {
      const { outreach } = await createTextSend(4, 0)
      const filter = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: eoOrgSlug, civicPanelMember },
      })
      await service.prisma.outreach.update({
        where: { id: outreach.id },
        data: { voterFileFilterId: filter.id },
      })
    }

    it('shows what it heard when every send asked it and it has 30 members', async () => {
      await exhaustedPanel(30)
      await askPanel(true)

      const res = await readStatus()

      expect(res.data.good).toBe(false)
      expect(res.data.shortCivicPanel).toBe(true)
      expect((await results()).data.readStatus.shortCivicPanel).toBe(true)
    })

    it('holds it back under 30 members', async () => {
      await exhaustedPanel(29)
      await askPanel(true)

      expect((await readStatus()).data.shortCivicPanel).toBeUndefined()
    })

    it('holds it back once a send went past the civic panel', async () => {
      await exhaustedPanel(30)
      await askPanel(true)
      await askPanel(false)

      expect((await readStatus()).data.shortCivicPanel).toBeUndefined()
    })
  })

  it('says enough answers, not representative, when the district cannot be read', async () => {
    readInputs.mockResolvedValue(null)
    const { outreach } = await createCodedSend(100, 3)

    const res = await readStatus()

    expect(res.data).toEqual({
      answers: 100,
      checkOut: true,
      needed: 100,
      groupsHeard: 0,
      groupsTotal: 0,
      groupsNext: 0,
      representativeAnswers: 100,
      representativeNeeded: 100,
      good: true,
      status: 'enoughAnswers',
      underrepresented: [],
      unheard: [],
      signal: null,
      answeredOutreachIds: [outreach.id],
    })
  })

  it('sizes for the smallest major group when the district is unknown', async () => {
    readInputs.mockResolvedValue(null)
    const { outreach } = await createTextSend(12, 0)

    const res = await readStatus()

    expect(res.data).toEqual({
      answers: 12,
      checkOut: true,
      needed: 100,
      groupsHeard: 0,
      groupsTotal: 0,
      groupsNext: 0,
      representativeAnswers: 12,
      representativeNeeded: 100,
      good: false,
      status: 'tooEarly',
      underrepresented: [],
      unheard: [],
      signal: null,
      answeredOutreachIds: [outreach.id],
    })
  })

  it('never reads the district on the request, and serves the read once it lands', async () => {
    await createCodedSend(16, 4)

    const first = await getReadStatus()

    expect(first.data).toMatchObject({ answers: 16, groupsTotal: 0 })
    await service.jobs.settle()
    expect((await getReadStatus()).data).toMatchObject({
      answers: 16,
      groupsTotal: 2,
      status: 'representative',
    })
  })

  it('reads a priority once per coded answers, and again after a new one', async () => {
    const { outreach } = await createCodedSend(12, 4)

    await readStatus()
    await readStatus()
    expect(readInputs).toHaveBeenCalledTimes(1)

    await code(outreach.id, [uuidv7()])
    await readStatus()

    expect(readInputs).toHaveBeenCalledTimes(2)
  })

  // A row the opinion model stored, its groups with wide ranges: served by
  // its counts, then rewritten without them.
  it('reads a row the model stored by its counts until its refresh lands', async () => {
    await createCodedSend(15, 3)
    const range = { mean: 0.5, low: 0.1, high: 0.9 }
    const stored = {
      result: {
        district: range,
        groups: [
          { dimension: 'age', value: '35to44', share: 0.8, answers: 12 },
          { dimension: 'age', value: '65plus', share: 0.2, answers: 3 },
        ].map((group) => ({ ...group, ...range })),
      },
      raceNameable: false,
      answersNeeded: 15,
    }
    await service.prisma.priorityRead.create({
      data: {
        priorityId,
        inputsKey: '2:stored-by-the-model',
        read: stored,
        computedAt: new Date(),
      },
    })

    expect((await getReadStatus()).data).toMatchObject({
      groupsHeard: 2,
      good: true,
      status: 'representative',
    })
    await service.jobs.settle()
    const row = await service.prisma.priorityRead.findUniqueOrThrow({
      where: { priorityId },
    })
    expect(row.inputsKey).not.toBe('2:stored-by-the-model')
    expect(row.read?.result.groups).toEqual([
      { dimension: 'age', value: '35to44', share: 0.8, answers: 12 },
      { dimension: 'age', value: '65plus', share: 0.2, answers: 3 },
    ])
  })

  it('serves the last read while a newer one is computed', async () => {
    const { outreach } = await createCodedSend(16, 4)
    expect((await readStatus()).data.groupsTotal).toBe(2)
    readInputs.mockImplementation(async ({ answers }) => ({
      ...inputsOf(answers),
      frame: [...FRAME, { count: 500, values: { age: '18to24' } }],
    }))

    await code(outreach.id, [uuidv7()])

    expect((await getReadStatus()).data.groupsTotal).toBe(2)
    await service.jobs.settle()
    expect((await getReadStatus()).data.groupsTotal).toBe(3)
  })

  it('tries again when the district could not be read', async () => {
    readInputs.mockResolvedValueOnce(null)
    await createCodedSend(16, 4)

    expect((await readStatus()).data.status).toBe('representative')
    expect(readInputs).toHaveBeenCalledTimes(2)
  })

  it('tries a district it could not read again on a view an hour later', async () => {
    readInputs.mockResolvedValue(null)
    await createCodedSend(16, 4)
    expect((await readStatus()).data.groupsTotal).toBe(0)
    readInputs.mockImplementation(async ({ answers }) => inputsOf(answers))

    expect((await readStatus()).data.groupsTotal).toBe(0)
    await service.prisma.priorityRead.update({
      where: { priorityId },
      data: { computedAt: new Date(Date.now() - 61 * 60 * 1000) },
    })

    expect((await readStatus()).data.groupsTotal).toBe(2)
  })

  it('refreshes every read a day old, for district data that moved under it', async () => {
    await createCodedSend(16, 4)
    await readStatus()
    await service.prisma.priorityRead.update({
      where: { priorityId },
      data: { computedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })

    await service.jobs.runSchedule('priorityReadRefreshDaily')

    expect(readInputs).toHaveBeenCalledTimes(2)
  })

  it("404s on a priority this office doesn't hold", async () => {
    const res = await readStatus(uuidv7())
    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('404s with serve-citizen-panels off', async () => {
    const flag = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false)
    onTestFinished(() => flag.mockRestore())

    const res = await readStatus()

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('GET /v1/priorities/:id/read-status under the district floor', () => {
  // Six age bands, two sexes and twelve tracts: twenty major groups, the
  // smallest tract 3% of the district, so the district needs 100 answers.
  const AGE_BANDS = ['18to24', '25to34', '35to44', '45to54', '55to64', '65plus']
  const GENDERS = ['male', 'female']
  const TRACTS = Array.from({ length: 12 }, (_, i) => `370210${1000 + i}`)
  const FLOOR_FRAME: ReadInputs['frame'] = TRACTS.flatMap((tract, t) =>
    AGE_BANDS.flatMap((age) =>
      GENDERS.map((gender) => ({
        count: t === 0 ? 33 : 97,
        values: { age, gender, tract },
      })),
    ),
  )
  // Answers spread evenly: every group gets at least three of 40.
  const valuesOf = (i: number) => ({
    age: AGE_BANDS[i % AGE_BANDS.length]!,
    gender: GENDERS[Math.floor(i / AGE_BANDS.length) % GENDERS.length]!,
    tract: TRACTS[i % TRACTS.length]!,
  })

  // The no answers placed first, so where they land never rests on the
  // order the answers are read in.
  beforeEach(() => {
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: FLOOR_FRAME,
      answers: [...answers]
        .sort((a, b) => a.yes - b.yes)
        .map((_answer, i) => ({
          answers: 1,
          values: valuesOf(i),
        })),
      raceNameable: false,
    }))
  })

  const answer = async (count: number, no: number) => {
    const { outreach, respondents } = await createTextSend(count, 0)
    await code(outreach.id, respondents.slice(no))
    await code(outreach.id, respondents.slice(0, no), PriorityAnswerCode.no)
  }

  // Every group has its three, so only the total holds it back.
  it('reads 40 answers over twenty groups as not yet representative', async () => {
    await answer(40, 2)

    const res = await readStatus()

    expect(res.data).toMatchObject({
      answers: 40,
      needed: 100,
      groupsHeard: 20,
      groupsTotal: 20,
      good: false,
      status: 'notYetRepresentative',
      underrepresented: [],
    })
  })

  it('reads as representative at the floor, nine in ten saying yes', async () => {
    await answer(100, 10)

    const res = await readStatus()

    expect(res.data).toMatchObject({
      answers: 100,
      needed: 100,
      groupsHeard: 20,
      groupsTotal: 20,
      good: true,
      status: 'representative',
    })
  })
})

describe('GET /v1/priorities/:id/read-status against census sex by age', () => {
  const zero = Object.fromEntries(
    ACS_COUNT_KEYS.map((key) => [key, 0]),
  ) as AcsCounts
  // The census says 60% of adults are 35 to 44 and 40% are 65 and over.
  const CENSUS: AcsCounts = {
    ...zero,
    populationMale35To44: 300,
    populationFemale35To44: 300,
    populationMale65Plus: 200,
    populationFemale65Plus: 200,
    populationMale18Plus: 500,
    populationFemale18Plus: 500,
  }
  const voterCell = (
    ageBand: DistrictCell['ageBand'],
    count: number,
  ): DistrictCell => ({
    ageBand,
    gender: null,
    tract: null,
    race: null,
    count,
  })

  const stubWarehouse = (voterFile: DistrictCell[]) => {
    readInputs.mockRestore()
    const stats = service.app.get(StatsService)
    vi.spyOn(stats, 'findDistrictCells').mockResolvedValue({
      district: CENSUS,
      cells: voterFile,
      tractAdults: new Map(),
    })
    vi.spyOn(stats, 'findAnswerCells').mockImplementation(
      async (_districtId, _dataset, answers) => [
        {
          ageBand: '35to44',
          gender: null,
          tract: null,
          race: null,
          yes: answers.length,
          count: answers.length,
        },
      ],
    )
  }

  it('asks for the answers round 1 is sized to, from the same frame', async () => {
    stubWarehouse([voterCell('35to44', 600), voterCell('65plus', 400)])
    await createCodedSend(1, 0)

    const res = await readStatus()

    const target = await service.app
      .get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE)
      .districtAnswersNeeded({ districtId: 'd-1', dataset: { base: 'voters' } })
    // The 65 and over are 40%: three answers from them takes 8 in all,
    // more than the 6 the groups alone are missing.
    expect(target).toBe(8)
    expect(res.data).toMatchObject({ needed: target, good: false })
  })

  it('names a group the census holds as major though the voter file is thin on it', async () => {
    // 2% of the voter file is 65 and over: under the 3% rule on its own.
    stubWarehouse([voterCell('35to44', 980), voterCell('65plus', 20)])
    await createCodedSend(8, 0)

    const res = await readStatus()

    expect(res.data).toMatchObject({
      groupsTotal: 2,
      groupsHeard: 1,
      good: false,
      status: 'tooEarly',
    })
    expect(res.data.underrepresented).toContain('age65plus')
  })
})

const AGE_BANDS = [
  '18to24',
  '25to34',
  '35to44',
  '45to54',
  '55to64',
  '65plus',
] as const
const RACES = ['white', 'black', 'hispanic', 'asian', 'other'] as const
const zeroCensus = Object.fromEntries(
  ACS_COUNT_KEYS.map((key) => [key, 0]),
) as AcsCounts
const LARGE_DISTRICT: AcsCounts = {
  ...zeroCensus,
  populationMale18To24: 500,
  populationFemale18To24: 500,
  populationMale25To34: 600,
  populationFemale25To34: 600,
  populationMale35To44: 600,
  populationFemale35To44: 600,
  populationMale45To54: 600,
  populationFemale45To54: 600,
  populationMale55To64: 600,
  populationFemale55To64: 600,
  populationMale65Plus: 700,
  populationFemale65Plus: 700,
  populationMale18Plus: 3600,
  populationFemale18Plus: 3600,
}
const tractsInCounty = (county: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${county}${String(i + 1).padStart(6, '0')}`,
  )
const voterFileOf = (tracts: string[]): DistrictCell[] =>
  tracts.flatMap((tract) =>
    AGE_BANDS.flatMap((ageBand) =>
      (['male', 'female'] as const).flatMap((gender) =>
        RACES.map((race) => ({ ageBand, gender, tract, race, count: 7 })),
      ),
    ),
  )

// The district's people and adults per tract from the warehouse, the read
// counted for real. `tractOf` places the i-th answer.
const stubLargeDistrict = (
  tracts: string[],
  tractOf: (i: number) => string | undefined,
) => {
  readInputs.mockRestore()
  // A district of its own, so no other test's cells are shared with it.
  vi.spyOn(
    service.app.get(ContactsService),
    'resolveEligibleDistrict',
  ).mockResolvedValue({ districtId: uuidv7(), dataset: { base: 'voters' } })
  const stats = service.app.get(StatsService)
  vi.spyOn(stats, 'findDistrictCells').mockResolvedValue({
    district: LARGE_DISTRICT,
    cells: voterFileOf(tracts),
    tractAdults: new Map(tracts.map((tract) => [tract, 2400])),
  })
  vi.spyOn(stats, 'findAnswerCells').mockImplementation(
    async (_districtId, _dataset, answers) =>
      answers.map((answer, i) => ({
        ageBand: AGE_BANDS[i % AGE_BANDS.length] ?? null,
        gender: i % 2 === 0 ? 'male' : 'female',
        tract: tractOf(i) ?? null,
        race: null,
        yes: answer.yes,
        count: 1,
      })),
  )
}

// A priority in a statewide district (North Carolina, 3,003 tracts): no
// tract holds 3% of the state, so its tracts group into county areas the
// read can name.
describe('GET /v1/priorities/:id read for a statewide district', () => {
  // A hundred counties, each a tract count falling off with its rank like a
  // state's: the largest is 19% of the state, 82 are under 1%.
  const COUNTIES = Array.from({ length: 100 }, (_, c) =>
    tractsInCounty(
      `37${String(2 * c + 1).padStart(3, '0')}`,
      c === 0 ? 577 : Math.round(579 / (c + 1)),
    ),
  )
  const TRACTS = COUNTIES.flat()

  beforeEach(() => {
    // Each answer from its own tract: the first 48 all in the largest
    // county's first run of tracts.
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
  })

  it('reads the status promptly, naming the areas not reached', async () => {
    expect(TRACTS).toHaveLength(3003)
    await createCodedSend(48, 0)

    const started = performance.now()
    const res = await measureEventLoopReplay(
      'statewide Civic read',
      async () => {
        expect((await getReadStatus()).status).toBe(HttpStatus.OK)
        await service.jobs.settle()
        return getReadStatus()
      },
      new URL(EVENT_LOOP_REPLAY_PROBE_PATH, service.client.defaults.baseURL),
    )
    expect(performance.now() - started).toBeLessThan(5000)

    // Six age bands and two sexes, every one heard, and the 11 areas
    // holding 3% of the state: five runs of the largest county, two of the
    // next, and four counties whole. Only the first run has answered.
    expect(res.data).toMatchObject({
      answers: 48,
      groupsTotal: 19,
      groupsHeard: 9,
      status: 'tooEarly',
    })
    expect(res.data.underrepresented).toContain('unreachedAreas')
    expect(res.data.unheard).toContain('unreachedAreas')
  })

  it('reads the results page promptly', async () => {
    await createCodedSend(48, 0)

    const started = performance.now()
    const res = await measureEventLoopReplay(
      'statewide Civic results',
      getResults,
      new URL(EVENT_LOOP_REPLAY_PROBE_PATH, service.client.defaults.baseURL),
    )
    expect(res.status).toBe(HttpStatus.OK)
    expect(performance.now() - started).toBeLessThan(5000)
    await service.jobs.settle()

    expect((await getResults()).data.groups.length).toBeGreaterThan(0)
  })
})

// A county-wide district: one county, so its 800 tracts split into runs.
describe('GET /v1/priorities/:id/read-status for a one-county district', () => {
  const TRACTS = tractsInCounty('37119', 800)

  it('names each run of tracts as an area', async () => {
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
    await createCodedSend(48, 0)

    const res = await readStatus()

    // Six age bands, two sexes and 30 runs of the county's tracts.
    expect(res.data).toMatchObject({
      answers: 48,
      groupsTotal: 38,
      groupsHeard: 10,
    })
    expect(res.data.underrepresented).toContain('unreachedAreas')
  })

  it("shows each area by its first named tract's name", async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
    await createCodedSend(48, 0)
    await service.prisma.censusTractName.create({
      data: {
        tractGeoid: TRACTS[0]!,
        name: 'West Asheville',
        source: CensusTractNameSource.neighborhood,
      },
    })

    const res = await results()

    expect(res.data.places).toHaveLength(30)
    expect(
      res.data.places.find((place) => place.key === '37119:1')?.label,
    ).toBe('Around West Asheville')
    expect(
      res.data.places
        .filter((place) => place.key !== '37119:1')
        .every((place) => place.label === undefined),
    ).toBe(true)
    expect(
      res.data.places.reduce((sum, place) => sum + place.answerShare, 0),
    ).toBeCloseTo(1)
    expect(JSON.stringify(res.data)).not.toMatch(/"lat"|"lng"/)
  })

  it('reads the tracts of the areas once the read wants them', async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
    await createCodedSend(48, 0)
    await service.prisma.censusTractName.create({
      data: {
        tractGeoid: TRACTS[0]!,
        name: 'West Asheville',
        source: CensusTractNameSource.neighborhood,
      },
    })
    // Counted a moment ago for a read that wanted no areas.
    await service.prisma.priorityResultsCensus.create({
      data: {
        priorityId,
        inputsKey: 'a read by tract',
        themeCells: Prisma.DbNull,
        areaTracts: Prisma.DbNull,
        computedAt: new Date(),
      },
    })

    const res = await results()

    expect(
      res.data.places.find((place) => place.key === '37119:1')?.label,
    ).toBe('Around West Asheville')
  })

  it('gives each missing area its short name from its first named tract', async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
    await createCodedSend(48, 0)
    // Answers come only from the first runs, so these areas are all short.
    await service.prisma.censusTractName.createMany({
      data: [
        {
          tractGeoid: TRACTS[200]!,
          name: 'around Haywood Rd',
          source: CensusTractNameSource.street,
          street: 'Haywood Rd',
        },
        {
          tractGeoid: TRACTS[400]!,
          name: 'West Asheville',
          source: CensusTractNameSource.neighborhood,
          street: 'State St',
        },
        {
          tractGeoid: TRACTS[401]!,
          name: 'West Asheville',
          source: CensusTractNameSource.neighborhood,
          street: 'Patton Ave',
        },
        {
          tractGeoid: TRACTS[600]!,
          name: 'around Fulshear Lake Trce',
          source: CensusTractNameSource.street,
          street: 'Fulshear Lake Trce',
          lat: 35.5,
          lng: -82.7,
        },
        {
          tractGeoid: TRACTS[700]!,
          name: 'around Fulshear Lake Trce',
          source: CensusTractNameSource.street,
          street: 'Fulshear Lake Trce',
          lat: 35.7,
          lng: -82.5,
        },
      ],
    })

    const gaps = (await results()).data.overview?.gaps
    const pairs = new Map(
      (gaps?.areas ?? []).map((area, i) => [area, gaps?.areaNames?.[i]]),
    )

    expect(gaps?.areaNames).toHaveLength(gaps?.areas.length ?? -1)
    expect(Object.fromEntries(pairs)).toEqual({
      'Around Haywood Rd': { name: 'Haywood Rd' },
      'Around West Asheville': { name: 'West Asheville' },
      'Around Fulshear Lake Trce, to the southwest': {
        name: 'Fulshear Lake Trce',
        direction: 'southwest',
      },
      'Around Fulshear Lake Trce, to the northeast': {
        name: 'Fulshear Lake Trce',
        direction: 'northeast',
      },
    })
  })

  it('says around once for an area named from a street', async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    stubLargeDistrict(TRACTS, (i) => TRACTS[i])
    await createCodedSend(48, 0)
    await service.prisma.censusTractName.create({
      data: {
        tractGeoid: TRACTS[0]!,
        name: 'around Haywood Rd',
        source: CensusTractNameSource.street,
      },
    })

    const res = await results()

    expect(
      res.data.places.find((place) => place.key === '37119:1')?.label,
    ).toBe('Around Haywood Rd')
    expect(res.data.points).toEqual([])
  })
})

describe('GET /v1/priorities/:id/results places', () => {
  const TRACTS = ['37021000100', '37021000200']

  it('names each major tract, and leaves a tract with no name unlabeled', async () => {
    const fillMissing = vi
      .spyOn(service.app.get(CensusTractNameService), 'fillMissing')
      .mockResolvedValue()
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: [
        { count: 600, values: { tract: TRACTS[0]! } },
        { count: 400, values: { tract: TRACTS[1]! } },
      ],
      answers: answers.map((_answer, i) => ({
        answers: 1,
        values: { tract: TRACTS[i % 4 === 0 ? 1 : 0]! },
      })),
      raceNameable: false,
    }))
    await createCodedSend(8, 0)
    await service.prisma.censusTractName.create({
      data: {
        tractGeoid: TRACTS[0]!,
        name: 'West Asheville',
        source: CensusTractNameSource.neighborhood,
      },
    })

    const res = await results()

    expect(res.data.places).toEqual([
      {
        key: TRACTS[0],
        label: 'West Asheville',
        districtShare: 0.6,
        answerShare: 0.75,
        answers: 6,
        answersTotal: 8,
      },
      {
        key: TRACTS[1],
        districtShare: 0.4,
        answerShare: 0.25,
        answers: 2,
        answersTotal: 8,
      },
    ])
    expect(fillMissing).toHaveBeenCalledWith(
      { districtId: 'd-1', dataset: { base: 'voters' } },
      TRACTS,
    )
  })

  it('names the parts still missing by name, counting the unnamed', async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    const three = [...TRACTS, '37021000300']
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: three.map((tract) => ({ count: 300, values: { tract } })),
      answers: answers.map((_answer, i) => ({
        answers: 1,
        values: { tract: three[i < 4 ? 0 : i < 6 ? 1 : 2]! },
      })),
      raceNameable: false,
    }))
    await createCodedSend(7, 0)
    await service.prisma.censusTractName.createMany({
      data: [
        {
          tractGeoid: TRACTS[0]!,
          name: 'West Asheville',
          source: CensusTractNameSource.neighborhood,
        },
        {
          tractGeoid: TRACTS[1]!,
          name: 'Biltmore Village',
          source: CensusTractNameSource.neighborhood,
        },
      ],
    })

    expect((await results()).data.overview?.gaps).toEqual({
      areas: ['Biltmore Village'],
      areaNames: [{ name: 'Biltmore Village' }],
      unnamedAreas: 1,
      groups: [],
    })
  })

  it('gives each missing area its name in parts, without around', async () => {
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    const three = [...TRACTS, '37021000300']
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: three.map((tract) => ({ count: 300, values: { tract } })),
      answers: answers.map((_answer, i) => ({
        answers: 1,
        values: { tract: three[i < 4 ? 0 : i < 6 ? 1 : 2]! },
      })),
      raceNameable: false,
    }))
    await createCodedSend(7, 0)
    await service.prisma.censusTractName.createMany({
      data: [
        {
          tractGeoid: TRACTS[0]!,
          name: 'around Redbird Ln',
          source: CensusTractNameSource.street,
          street: 'Redbird Ln',
        },
        {
          tractGeoid: TRACTS[1]!,
          name: 'around Fulshear Lake Trce',
          source: CensusTractNameSource.street,
          street: 'Fulshear Lake Trce',
          lat: 29.69,
          lng: -95.92,
        },
        {
          tractGeoid: '37021000300',
          name: 'around Fulshear Lake Trce',
          source: CensusTractNameSource.street,
          street: 'Fulshear Lake Trce',
          lat: 29.71,
          lng: -95.88,
        },
      ],
    })

    const res = await results()

    expect(res.data.overview?.gaps).toEqual({
      areas: [
        'around Fulshear Lake Trce, to the southwest',
        'around Fulshear Lake Trce, to the northeast',
      ],
      areaNames: [
        { name: 'Fulshear Lake Trce', direction: 'southwest' },
        { name: 'Fulshear Lake Trce', direction: 'northeast' },
      ],
      unnamedAreas: 0,
      groups: [],
    })
    // The place list keeps the whole label.
    expect(res.data.places.map(({ label }) => label)).toContain(
      'around Fulshear Lake Trce, to the southwest',
    )
  })
})

describe('GET /v1/priorities/:id/results bubbles', () => {
  it('draws each tenth-mile cell respondents live in, one person included, with the unheard residents on half-mile squares, never an id or a point', async () => {
    const source = service.app.get<CensusCompositionSource>(
      CENSUS_COMPOSITION_SOURCE,
    )
    vi.mocked(source.placeBubbles).mockRestore()
    const cells = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([
        {
          row: 23470,
          col: -54930,
          grain: 1,
          people: 9,
          share: 0.9,
          districtShare: 0.2,
          areaShare: 1,
          areaDistrictShare: 0.5,
        },
        {
          row: 23471,
          col: -54930,
          grain: 1,
          people: 1,
          share: 0.1,
          districtShare: 0.1,
          areaShare: 1,
          areaDistrictShare: 0.5,
        },
        {
          row: 4694,
          col: -10986,
          grain: 5,
          people: 0,
          share: 0,
          districtShare: 0.5,
        },
      ])
    onTestFinished(() => cells.mockRestore())
    const { respondents } = await createTextSend(10, 0)

    const res = await results()

    expect(res.data.bubbles).toEqual([
      {
        lat: 35.20575,
        lng: -82.39425,
        people: 9,
        share: 0.9,
        districtShare: 0.2,
        areaShare: 1,
        areaDistrictShare: 0.5,
      },
      {
        lat: 35.20725,
        lng: -82.39425,
        people: 1,
        share: 0.1,
        districtShare: 0.1,
        areaShare: 1,
        areaDistrictShare: 0.5,
      },
      {
        lat: 35.20875,
        lng: -82.39125,
        people: 0,
        share: 0,
        districtShare: 0.5,
      },
    ])
    expect(cells).toHaveBeenCalledWith(
      'd-1',
      { base: 'voters' },
      expect.arrayContaining(respondents),
      0.0015,
    )
    const sent = JSON.stringify(res.data.bubbles)
    for (const id of respondents) expect(sent).not.toContain(id)

    cells.mockClear()
    const again = await getResults()

    expect(again.data.bubbles).toHaveLength(3)
    expect(cells).not.toHaveBeenCalled()
  })

  it('asks for no cells with no respondents', async () => {
    const bubbles = vi.mocked(
      service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE)
        .placeBubbles,
    )
    await createTextSend(0, 3)

    const res = await results()

    expect(res.data.bubbles).toEqual([])
    expect(bubbles).not.toHaveBeenCalled()
  })
})

describe('POST /v1/voters/voter-file/filter kept to the parts not reached yet', () => {
  const REACHED = '37021000100'
  const UNREACHED = '37021000200'
  const TRACT_FRAME: ReadInputs['frame'] = [
    { count: 500, values: { tract: REACHED } },
    { count: 500, values: { tract: UNREACHED } },
  ]
  const reachedCell = (input: {
    answers: PersonAnswer[]
  }): ReadInputs['answers'][number] => ({
    answers: input.answers.length,
    values: { tract: REACHED },
  })
  const inside = [uuidv7(), uuidv7()]

  const createFilter = (body: Record<string, unknown>) =>
    service.client.post('/v1/voters/voter-file/filter', body, headers())

  let gridCells: MockInstance<StatsService['findTractGridCells']>
  let geoMembers: MockInstance<ContactsService['resolveGeoMemberIds']>

  beforeEach(() => {
    // The read counts the district's two tracts: REACHED has voices,
    // UNREACHED has none.
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: TRACT_FRAME,
      answers: answers.length === 0 ? [] : [reachedCell({ answers })],
      raceNameable: false,
    }))
    gridCells = vi
      .spyOn(service.app.get(StatsService), 'findTractGridCells')
      .mockResolvedValue([
        { row: 8900, col: -20640 },
        { row: 8900, col: -20639 },
      ])
    geoMembers = vi
      .spyOn(service.app.get(ContactsService), 'resolveGeoMemberIds')
      .mockResolvedValue(inside)
  })

  it('saves the area as the list boundary, with its people frozen', async () => {
    await createCodedSend(160, 0)
    await readStatus()

    const res = await createFilter({
      name: 'Parts we have not heard from',
      unreachedAreaOfPriorityId: priorityId,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(gridCells).toHaveBeenCalledWith(
      'd-1',
      { base: 'voters' },
      [UNREACHED],
      0.004,
    )
    const row = await service.prisma.voterFileFilter.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.geoPoly).toMatchObject({ type: 'Polygon' })
    expect(row.geoPolyLabels).toEqual([
      { name: 'Not reached yet', color: '#d97706' },
    ])
    expect(geoMembers.mock.calls[0]?.[1]).toEqual(row.geoPoly)
    const members = await service.prisma.voterFileFilterGeoMember.findMany({
      where: { voterFileFilterId: res.data.id },
      select: { personId: true },
    })
    expect(members.map((m) => m.personId).sort()).toEqual([...inside].sort())
  })

  it('draws a sample only from the people inside the area', async () => {
    await createCodedSend(160, 0)
    await readStatus()
    const draw = vi
      .spyOn(service.app.get(ContactsService), 'drawListSample')
      .mockResolvedValue([inside[0]!])

    const res = await createFilter({
      name: 'A sample where we have not heard',
      unreachedAreaOfPriorityId: priorityId,
      sample: { size: 1 },
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(draw.mock.calls[0]?.[2]).toMatchObject({
      size: 1,
      withinPersonIds: inside,
    })
  })

  it('refuses when every part of the district has answered', async () => {
    readInputs.mockImplementation(async ({ answers }) => ({
      frame: [{ count: 500, values: { tract: REACHED } }],
      answers: [reachedCell({ answers })],
      raceNameable: false,
    }))
    await createCodedSend(160, 0)
    await readStatus()

    const res = await createFilter({
      name: 'Nowhere left',
      unreachedAreaOfPriorityId: priorityId,
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it("saves the tracts of a large district's areas not reached yet", async () => {
    // 800 tracts in one county, so 30 runs of tracts; four answers from the
    // middle of each run but the last.
    const tracts = Array.from(
      { length: 800 },
      (_, i) => `37119${String(i + 1).padStart(6, '0')}`,
    )
    stubLargeDistrict(
      tracts,
      (i) => tracts[Math.floor(((i % 29) + 0.5) * (800 / 30))],
    )
    await createCodedSend(29 * 4, 0)
    await readStatus()

    const res = await createFilter({
      name: 'Parts we have not heard from',
      unreachedAreaOfPriorityId: priorityId,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    // The last run: the county's last 27 tracts.
    expect(gridCells).toHaveBeenCalledWith(
      expect.any(String),
      { base: 'voters' },
      tracts.slice(773),
      0.004,
    )
  })

  it("404s on another office's priority", async () => {
    const res = await createFilter({
      name: 'Not ours',
      unreachedAreaOfPriorityId: 'not-a-priority',
    })
    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('GET /v1/priorities', () => {
  const list = () =>
    service.client.get<{ id: string; answers?: number }[]>(
      '/v1/priorities',
      headers(),
    )

  it('carries how many people answered each priority', async () => {
    await createTextSend(5, 2)

    const res = await list()

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual([
      expect.objectContaining({ id: priorityId, answers: 5 }),
    ])
  })

  it('leaves the count off with serve-citizen-panels off', async () => {
    await createTextSend(5, 0)
    const flag = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false)
    onTestFinished(() => flag.mockRestore())

    const res = await list()

    expect(res.data[0]).not.toHaveProperty('answers')
  })
})
