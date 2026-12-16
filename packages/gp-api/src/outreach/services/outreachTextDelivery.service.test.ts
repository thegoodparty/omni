import type { PeopleListResponse, Person } from '@goodparty_org/contracts'
import { NotFoundException } from '@nestjs/common'
import type { WebClient } from '@slack/web-api'
import { PinoLogger } from 'nestjs-pino'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { FeaturesService } from '@/features/services/features.service'
import {
  OutreachStatus,
  OutreachType,
  PollAudienceKind,
} from '@/generated/prisma'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { SERVE_TEXT_SEND_API_FLAG } from '@/shared/util/servePanelWaveAgentFlag.util'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { VoterFileFilterService } from '@/voters/services/voterFileFilter.service'
import { appEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import { useTestService } from '@/test-service'
import {
  TextDeliveryHandoff,
  TextDeliveryHandoffPort,
} from '../interfaces/textDeliveryHandoff.interface'
import {
  API_HANDLING_NOTE,
  sendTextDeliverySlackMessage,
} from '../util/textDeliverySlack.util'
import { OutreachTextDeliveryService } from './outreachTextDelivery.service'
import { OutreachTextHandoffService } from './outreachTextHandoff.service'
import { OutreachTextSendFundingService } from './outreachTextSendFunding.service'

const service = useTestService()

const ORG_SLUG = 'eo-text-delivery'
const BUCKET = 'text-delivery-csvs'

const person = (id: string, cellPhone: string): Person =>
  ({
    id,
    firstName: 'Jane',
    lastName: 'Doe',
    cellPhone,
    address: { city: 'Springfield', state: 'CA', zip: '90210' },
  }) as Person

// resolveFilterAudience reads `people`, and `pagination.totalResults` on the
// first page (its pre-flight cap); the rest of PeopleListResponse is
// irrelevant to it. The count defaults to the page's own length, which is what
// people-db would report for a single-page audience — pass it explicitly to
// describe a filter matching more rows than this page carries.
const peoplePage = (people: Person[], totalResults?: number) =>
  ({
    people,
    pagination: { totalResults: totalResults ?? people.length },
  }) as unknown as PeopleListResponse

/** A stand-in S3 that remembers what was written, so get-or-create is real. */
const makeS3Stub = () => {
  const objects = new Map<string, string>()
  return {
    objects,
    getFile: vi.fn((bucket: string, key: string) =>
      Promise.resolve(objects.get(`${bucket}/${key}`)),
    ),
    uploadFile: vi.fn((bucket: string, body: string, key: string) => {
      objects.set(`${bucket}/${key}`, body)
      return Promise.resolve(`https://${bucket}/${key}`)
    }),
  }
}

describe('OutreachTextDeliveryService', () => {
  let delivery: OutreachTextDeliveryService
  let contacts: ContactsService
  let s3: ReturnType<typeof makeS3Stub>
  let handoffs: TextDeliveryHandoff[]
  let handoffPort: TextDeliveryHandoffPort
  let warn: ReturnType<typeof vi.fn>

  // Hand-built so the vendor edges (S3, the hand-off port) are stubbed, and
  // handed the two properties createPrismaBase injects.
  const buildDelivery = (port: TextDeliveryHandoffPort) => {
    const built = new OutreachTextDeliveryService(
      contacts,
      service.app.get(VoterFileFilterService),
      service.app.get(ContactInteractionTextService),
      s3 as unknown as S3Service,
      port,
      service.app.get(OutreachTextSendFundingService),
      service.app.get(FeaturesService),
      service.app.get(OrganizationsService),
    )
    Reflect.set(built, '_prisma', service.prisma)
    Reflect.set(built, 'logger', {
      setContext: vi.fn(),
      info: vi.fn(),
      warn,
      error: vi.fn(),
    } as unknown as PinoLogger)
    built.onModuleInit()
    return built
  }

  const seedSend = async (
    opts: { status?: OutreachStatus; slug?: string; ownerId?: number } = {},
  ) => {
    const slug = opts.slug ?? ORG_SLUG
    await service.prisma.organization.create({
      data: { slug, ownerId: opts.ownerId ?? service.user.id },
    })
    const filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: slug, name: 'constituents' },
    })
    const outreach = await service.prisma.outreach.create({
      data: {
        outreachType: OutreachType.text,
        organizationSlug: slug,
        voterFileFilterId: filter.id,
        status: opts.status ?? OutreachStatus.pending,
        // Every legitimate send reaches delivery paid at checkout.
        stripeCheckoutSessionId: `cs_test_${slug}`,
      },
    })
    return { slug, filter, outreach }
  }

  const input = (outreachId: number, overrides = {}) => ({
    outreachId,
    audience: { kind: 'savedFilter' as const, voterFileFilterId: 0 },
    message: 'A note from your council member.',
    scheduledLocalDate: '2026-10-05',
    sendSeq: 1,
    ...overrides,
  })

  const recipientRows = (outreachId: number) =>
    service.prisma.outreachTextRecipient.findMany({
      where: { outreachId },
      orderBy: { personId: 'asc' },
    })

  const interactionRows = (outreachId: number) =>
    service.prisma.contactInteractionText.findMany({
      where: { outreachId },
      orderBy: { personId: 'asc' },
    })

  // A redelivery that matters is one where the previous attempt died before
  // the spine advanced, so the row is still `pending`. Simulate that rather
  // than calling requestSend twice against an `in_progress` row, which the
  // claim correctly refuses.
  const seedOptOuts = (slug: string, personIds: string[]) =>
    service.prisma.contactInteractionText.createMany({
      data: personIds.map((personId) => ({
        organizationSlug: slug,
        personId,
        occurredAt: new Date(),
        optedOutAt: new Date(),
      })),
    })

  const resetToPending = (outreachId: number) =>
    service.prisma.outreach.update({
      where: { id: outreachId },
      data: { status: OutreachStatus.pending },
    })

  const statusOf = async (outreachId: number) =>
    (
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: outreachId },
        select: { status: true },
      })
    ).status

  beforeEach(() => {
    vi.stubEnv('OUTREACH_TEXT_CSVS_BUCKET', BUCKET)
    contacts = service.app.get(ContactsService)
    s3 = makeS3Stub()
    handoffs = []
    handoffPort = {
      send: vi.fn((handoff: TextDeliveryHandoff) => {
        handoffs.push(handoff)
        return Promise.resolve()
      }),
    }
    warn = vi.fn()
    delivery = buildDelivery(handoffPort)
  })

  it('resolves a saved filter, writes the CSV, captures recipients and advances the spine', async () => {
    const { outreach, filter } = await seedSend()
    const findContactsForFilter = vi
      .spyOn(contacts, 'findContactsForFilter')
      .mockResolvedValue(
        peoplePage([person('p-1', '5551230001'), person('p-2', '5551230002')]),
      )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(result).toEqual({
      audienceResolved: true,
      recipientCount: 2,
      excludedOptedOutCount: 0,
      excludedDuplicateCount: 0,
      sendKey: `Some/${outreach.id}-1.csv`,
    })
    expect(findContactsForFilter).toHaveBeenCalledTimes(1)

    const csv = s3.objects.get(`${BUCKET}/Some/${outreach.id}-1.csv`)
    expect(csv?.split('\n')[0]).toBe('id,firstName,lastName,cellPhone')
    expect(csv?.split('\n')).toHaveLength(3)

    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
      'p-2',
    ])
    expect((await interactionRows(outreach.id)).map((r) => r.personId)).toEqual(
      ['p-1', 'p-2'],
    )
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0]).toMatchObject({
      outreachId: String(outreach.id),
      sendSeq: 1,
      recipientCount: 2,
      message: 'A note from your council member.',
    })
    expect(handoffs[0]?.csv.fileContent.toString()).toBe(csv)
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
  })

  it('reuses the object at the deterministic key instead of resampling', async () => {
    const { outreach, filter } = await seedSend()
    const findContactsForFilter = vi
      .spyOn(contacts, 'findContactsForFilter')
      .mockResolvedValue(peoplePage([person('p-1', '5551230001')]))
    const args = input(outreach.id, {
      audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
    })

    const first = await delivery.requestSend(args)

    // A different audience on the second pass: if the key were not honored,
    // the recipient rows would change.
    findContactsForFilter.mockResolvedValue(
      peoplePage([person('p-9', '5559990009')]),
    )
    await resetToPending(outreach.id)
    const second = await delivery.requestSend(args)

    expect(second.sendKey).toBe(first.sendKey)
    // The reuse path resolved nothing, so its counts mean "not measured".
    expect(first.audienceResolved).toBe(true)
    expect(second.audienceResolved).toBe(false)
    expect(findContactsForFilter).toHaveBeenCalledTimes(1)
    expect(s3.uploadFile).toHaveBeenCalledTimes(1)
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
    ])
    expect(await interactionRows(outreach.id)).toHaveLength(1)
    expect(handoffs).toHaveLength(2)
  })

  it('keys the CSV on sendSeq, so an expansion resolves its own audience', async () => {
    const { outreach, filter } = await seedSend()
    const findContactsForFilter = vi
      .spyOn(contacts, 'findContactsForFilter')
      .mockResolvedValue(peoplePage([person('p-1', '5551230001')]))

    await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )
    findContactsForFilter.mockResolvedValue(
      peoplePage([person('p-2', '5551230002')]),
    )
    await service.prisma.outreachPoll.create({
      data: {
        outreachId: outreach.id,
        topic: 'roads',
        audienceKind: PollAudienceKind.sample,
        biasOverridden: false,
      },
    })
    await service.prisma.outreachPollExpansion.create({
      data: {
        outreachId: outreach.id,
        sendSeq: 2,
        textCount: 1,
        status: OutreachStatus.pending,
        approvedAt: new Date(),
        stripeCheckoutSessionId: 'cs_test_expansion',
      },
    })
    const second = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        sendSeq: 2,
      }),
    )

    expect(second.sendKey).toBe(`Some/${outreach.id}-2.csv`)
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
    expect(
      (
        await service.prisma.outreachPollExpansion.findUniqueOrThrow({
          where: {
            outreachId_sendSeq: { outreachId: outreach.id, sendSeq: 2 },
          },
        })
      ).status,
    ).toBe(OutreachStatus.in_progress)
    expect(findContactsForFilter).toHaveBeenCalledTimes(2)
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
      'p-2',
    ])
  })

  it('counts the opt-outs THIS audience lost, not the org total', async () => {
    const { outreach, filter, slug } = await seedSend()
    // Four historical opt-outs in the org; the filter only reaches one.
    await seedOptOuts(slug, ['gone-1', 'gone-2', 'gone-3', 'p-optout'])
    const findContactsForFilter = vi
      .spyOn(contacts, 'findContactsForFilter')
      .mockResolvedValue(
        peoplePage([
          person('p-1', '5551230001'),
          person('p-optout', '5551230002'),
        ]),
      )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    // 1, not 4. The org's opt-out history is not this send's loss.
    expect(result.excludedOptedOutCount).toBe(1)
    expect(result.recipientCount).toBe(1)
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
    ])
    // The scrub is applied in-process, which is the only way the count above
    // is knowable: ids sent upstream never come back to be counted.
    expect(findContactsForFilter.mock.calls[0]?.[3]).toEqual(new Set())
  })

  it('reports zero when the org has opt-outs the filter does not reach', async () => {
    const { outreach, filter, slug } = await seedSend()
    await seedOptOuts(slug, ['gone-1', 'gone-2'])
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(result.excludedOptedOutCount).toBe(0)
    expect(result.recipientCount).toBe(1)
  })

  it('does not let an opted-out person claim a phone from a reachable one', async () => {
    const { outreach, filter, slug } = await seedSend()
    await seedOptOuts(slug, ['p-optout'])
    // Same number, opted-out person first: scrubbing before dedupe is what
    // keeps the reachable person on the send.
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([
        person('p-optout', '5551230001'),
        person('p-keep', '5551230001'),
      ]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-keep',
    ])
    expect(result).toMatchObject({
      excludedOptedOutCount: 1,
      excludedDuplicateCount: 0,
    })
  })

  it('reports the duplicate phones the resolution dropped', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([
        person('p-1', '5551230001'),
        person('p-2', '5551230001'),
        person('p-3', '5551230003'),
      ]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(result).toMatchObject({
      recipientCount: 2,
      excludedDuplicateCount: 1,
    })
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
      'p-3',
    ])
  })

  describe('the phone scrub', () => {
    // An earlier send of the org's that texted `phone` as `personId`.
    const seedEarlierSend = async (
      slug: string,
      recipient: { personId: string; phone: string; optedOut?: boolean },
      asksToJoinCivicPanel = false,
    ) => {
      const earlier = await service.prisma.outreach.create({
        data: {
          outreachType: OutreachType.text,
          organizationSlug: slug,
          status: OutreachStatus.completed,
          asksToJoinCivicPanel,
        },
      })
      await service.prisma.outreachTextRecipient.create({
        data: {
          outreachId: earlier.id,
          organizationSlug: slug,
          personId: recipient.personId,
          phone: recipient.phone,
        },
      })
      await service.prisma.contactInteractionText.create({
        data: {
          organizationSlug: slug,
          personId: recipient.personId,
          outreachId: earlier.id,
          occurredAt: new Date(),
          optedOutAt: recipient.optedOut ? new Date() : null,
        },
      })
    }

    const asInvite = (outreachId: number) =>
      service.prisma.outreach.update({
        where: { id: outreachId },
        data: { asksToJoinCivicPanel: true },
      })

    it('drops another voter on a number that opted out', async () => {
      const { outreach, filter, slug } = await seedSend()
      await seedEarlierSend(slug, {
        personId: 'p-stopped',
        phone: '+15551230009',
        optedOut: true,
      })
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([
          person('p-1', '5551230001'),
          person('p-same-number', '5551230009'),
        ]),
      )

      const result = await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      )

      expect(result).toMatchObject({
        recipientCount: 1,
        excludedOptedOutCount: 1,
      })
      expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual(
        ['p-1'],
      )
    })

    it('drops a number an earlier invite texted from an invite', async () => {
      const { outreach, filter, slug } = await seedSend()
      await asInvite(outreach.id)
      await seedEarlierSend(
        slug,
        { personId: 'p-invited', phone: '+15551230009' },
        true,
      )
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([
          person('p-1', '5551230001'),
          person('p-same-number', '5551230009'),
        ]),
      )

      const result = await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      )

      expect(result).toMatchObject({
        recipientCount: 1,
        excludedDuplicateCount: 1,
        excludedOptedOutCount: 0,
      })
      expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual(
        ['p-1'],
      )
    })

    it('still texts an invited number from a send that is not an invite', async () => {
      const { outreach, filter, slug } = await seedSend()
      await seedEarlierSend(
        slug,
        { personId: 'p-invited', phone: '+15551230009' },
        true,
      )
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-same-number', '5551230009')]),
      )

      const result = await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      )

      expect(result).toMatchObject({
        recipientCount: 1,
        excludedDuplicateCount: 0,
      })
    })

    it('leaves another organization’s opt-outs alone', async () => {
      const { outreach, filter } = await seedSend()
      await service.prisma.organization.create({
        data: { slug: 'eo-other-office', ownerId: service.user.id },
      })
      await seedEarlierSend('eo-other-office', {
        personId: 'p-stopped',
        phone: '+15551230009',
        optedOut: true,
      })
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-same-number', '5551230009')]),
      )

      const result = await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      )

      expect(result).toMatchObject({
        recipientCount: 1,
        excludedOptedOutCount: 0,
      })
    })
  })

  const stubPoolSize = (total: number) =>
    vi.spyOn(contacts, 'getDistrictStats').mockResolvedValue({
      totalConstituentsWithCellPhone: total,
    } as never)

  it('resolves the sample branch', async () => {
    const { outreach } = await seedSend()
    stubPoolSize(100)
    const sampleContacts = vi
      .spyOn(contacts, 'sampleContacts')
      .mockResolvedValue([
        person('s-1', '5552220001'),
        person('s-2', '5552220001'),
        person('s-3', '5552220003'),
      ] as never)

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'sample', size: 3, excludePersonIds: ['skip-me'] },
      }),
    )

    expect(sampleContacts).toHaveBeenCalledWith(
      { size: 3, excludeIds: ['skip-me'] },
      expect.objectContaining({ slug: ORG_SLUG }),
    )
    // Dedupe applies to the sample branch too — the capture row is a
    // phone-to-person map either way.
    expect(result).toMatchObject({
      recipientCount: 2,
      excludedDuplicateCount: 1,
    })
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      's-1',
      's-3',
    ])
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
  })

  it('narrows the sample POOL with the scrub and so loses nobody', async () => {
    const { outreach, slug } = await seedSend()
    stubPoolSize(100)
    await seedOptOuts(slug, ['p-optout'])
    const sampleContacts = vi
      .spyOn(contacts, 'sampleContacts')
      .mockResolvedValue([person('s-1', '5552220001')] as never)

    const result = await delivery.requestSend(
      input(outreach.id, { audience: { kind: 'sample', size: 1 } }),
    )

    expect(sampleContacts).toHaveBeenCalledWith(
      { size: 1, excludeIds: ['p-optout'] },
      expect.objectContaining({ slug }),
    )
    // A sample asks for N and still gets N, so this audience lost nobody.
    // 0 is the honest answer here, unlike the filter branch.
    expect(result.excludedOptedOutCount).toBe(0)
    expect(result.recipientCount).toBe(1)
  })

  describe('sample audience against a pool that shrinks', () => {
    // Stands in for people-api: a draw excludes inside the query and, like
    // `samplePeople`, refuses a size the pool minus the exclusions cannot
    // fill.
    const stubPoolOf = (total: number) => {
      stubPoolSize(total)
      return vi.spyOn(contacts, 'sampleContacts').mockImplementation((({
        size,
        excludeIds,
      }: {
        size: number
        excludeIds: string[]
      }) => {
        const excluded = new Set(excludeIds)
        const eligible = Array.from({ length: total }, (_, i) => i)
          .map((i) => person(`p-${i}`, `55500${String(i).padStart(5, '0')}`))
          .filter((p) => !excluded.has(p.id))
        if (eligible.length < size) {
          throw new Error('Not enough non-excluded constituents')
        }
        return Promise.resolve(eligible.slice(0, size))
      }) as never)
    }

    it('draws exactly size people, none opted out, from a pool of 100', async () => {
      const { outreach, slug } = await seedSend()
      const optedOut = Array.from({ length: 10 }, (_, i) => `p-${i}`)
      await seedOptOuts(slug, optedOut)
      stubPoolOf(100)

      const result = await delivery.requestSend(
        input(outreach.id, { audience: { kind: 'sample', size: 50 } }),
      )

      expect(result.recipientCount).toBe(50)
      const delivered = (await recipientRows(outreach.id)).map(
        (r) => r.personId,
      )
      expect(delivered).toHaveLength(50)
      expect(delivered.filter((id) => optedOut.includes(id))).toEqual([])
    })

    it('clamps to what is left when someone opted out after checkout', async () => {
      const { outreach, slug } = await seedSend()
      await seedOptOuts(slug, ['p-0'])
      const sampleContacts = stubPoolOf(100)

      const result = await delivery.requestSend(
        input(outreach.id, { audience: { kind: 'sample', size: 100 } }),
      )

      expect(sampleContacts).toHaveBeenCalledWith(
        { size: 99, excludeIds: ['p-0'] },
        expect.objectContaining({ slug }),
      )
      expect(result.terminalReason).toBeUndefined()
      expect(result.recipientCount).toBe(99)
      expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
      expect(warn).toHaveBeenCalledWith(
        { outreachId: outreach.id, requested: 100, delivered: 99 },
        expect.stringContaining('Sample pool shrank'),
      )
    })

    it('fails the send when nobody is left to reach', async () => {
      const { outreach, slug } = await seedSend()
      await seedOptOuts(slug, ['p-0', 'p-1'])
      const sampleContacts = stubPoolOf(2)

      const result = await delivery.requestSend(
        input(outreach.id, { audience: { kind: 'sample', size: 2 } }),
      )

      expect(sampleContacts).not.toHaveBeenCalled()
      expect(result.terminalReason).toBe('send_failed')
    })
  })

  it('hands a canceled send off to nobody', async () => {
    const { outreach, filter } = await seedSend({
      status: OutreachStatus.canceled,
    })
    const findContactsForFilter = vi
      .spyOn(contacts, 'findContactsForFilter')
      .mockResolvedValue(peoplePage([person('p-1', '5551230001')]))

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    // Nothing irreversible: no audience resolved, no CSV, no capture rows,
    // and above all nothing sitting in a human's queue to send.
    expect(findContactsForFilter).not.toHaveBeenCalled()
    expect(s3.uploadFile).not.toHaveBeenCalled()
    expect(handoffPort.send).not.toHaveBeenCalled()
    expect(await recipientRows(outreach.id)).toHaveLength(0)
    expect(await interactionRows(outreach.id)).toHaveLength(0)
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.canceled)
    expect(result).toMatchObject({ audienceResolved: false, recipientCount: 0 })
  })

  it('does nothing for a send the spine has already advanced', async () => {
    const { outreach, filter } = await seedSend({
      status: OutreachStatus.in_progress,
    })
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )

    await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(handoffPort.send).not.toHaveBeenCalled()
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
  })

  describe('agent hand-off', () => {
    const agentHandoff = {
      mode: 'auto' as const,
      sendAt: new Date('2026-10-05T15:00:00.000Z'),
      timeZone: 'America/Chicago',
    }

    const handoffRows = (outreachId: number) =>
      service.prisma.outreachTextHandoff.findMany({ where: { outreachId } })

    it('records one queued agent row with the caller-given schedule and says so in the hand-off', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )

      await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
          agentHandoff,
        }),
      )

      const rows = await handoffRows(outreach.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        handler: 'agent',
        status: 'queued',
        mode: 'auto',
        sendAt: agentHandoff.sendAt,
        timeZone: 'America/Chicago',
      })
      expect(handoffs[0]?.agentHandoff).toEqual({
        mode: 'auto',
        sendAt: agentHandoff.sendAt,
        timeZone: 'America/Chicago',
      })
    })

    it('records an api row at pending with the recipient CSV key and count', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001'), person('p-2', '5551230002')]),
      )

      const result = await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
          agentHandoff: { ...agentHandoff, handler: 'api', mode: 'shadow' },
        }),
      )

      const rows = await handoffRows(outreach.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        handler: 'api',
        mode: 'shadow',
        status: 'queued',
        apiStep: 'pending',
        recipientCsvKey: result.sendKey,
        recipientCount: 2,
        apiCampaignId: null,
        sentAt: null,
      })
    })

    it('leaves the api columns null on an agent row', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )

      await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
          agentHandoff,
        }),
      )

      expect((await handoffRows(outreach.id))[0]).toMatchObject({
        handler: 'agent',
        apiStep: null,
        recipientCsvKey: null,
        recipientCount: null,
      })
    })

    it('writes no row and flags nothing without agentHandoff', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )

      await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      )

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(handoffs[0]?.agentHandoff).toBeUndefined()
    })

    it('keeps the row single when a failed hand-off is redelivered', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )
      vi.mocked(handoffPort.send).mockRejectedValueOnce(new Error('slack down'))
      const args = input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        agentHandoff,
      })

      await expect(delivery.requestSend(args)).rejects.toThrow('slack down')
      await delivery.requestSend(args)

      expect(await handoffRows(outreach.id)).toHaveLength(1)
      expect(handoffs).toHaveLength(1)
    })

    it('writes the row under the send’s sendSeq, beside the first send’s row', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )
      await delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
          agentHandoff,
        }),
      )
      await service.prisma.outreachPoll.create({
        data: {
          outreachId: outreach.id,
          topic: 'roads',
          audienceKind: PollAudienceKind.sample,
          biasOverridden: false,
        },
      })
      await service.prisma.outreachPollExpansion.create({
        data: {
          outreachId: outreach.id,
          sendSeq: 2,
          textCount: 1,
          status: OutreachStatus.pending,
          approvedAt: new Date(),
          stripeCheckoutSessionId: 'cs_test_expansion',
        },
      })
      const expansion = input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        sendSeq: 2,
        agentHandoff,
      })

      await delivery.requestSend(expansion)

      expect(
        (await handoffRows(outreach.id))
          .map((row) => row.sendSeq)
          .sort((a, b) => a - b),
      ).toEqual([1, 2])

      await service.prisma.outreachPollExpansion.update({
        where: { outreachId_sendSeq: { outreachId: outreach.id, sendSeq: 2 } },
        data: { status: OutreachStatus.pending },
      })
      await delivery.requestSend(expansion)

      expect(await handoffRows(outreach.id)).toHaveLength(2)
    })

    it('leaves no hand-off row when the recipient map write fails', async () => {
      const { outreach, filter } = await seedSend()
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )
      // A real failing statement in the same transaction, so the rollback
      // under test is the database's rather than a mock's.
      vi.spyOn(
        service.prisma.outreachTextRecipient,
        'createMany',
      ).mockImplementationOnce(
        () => service.prisma.$executeRaw`SELECT 1 / 0` as never,
      )

      await expect(
        delivery.requestSend(
          input(outreach.id, {
            audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
            agentHandoff,
          }),
        ),
      ).rejects.toThrow()

      expect(await handoffRows(outreach.id)).toHaveLength(0)
    })
  })

  describe('the api plan behind serve-text-send-api', () => {
    const OWNER_EMAIL = 'official@example.com'
    const DISTRICT = {
      id: 'district',
      l2Type: 'City',
      l2Name: 'Anywhere',
    }
    let variant: string | null
    let getFeatureVariant: MockInstance<FeaturesService['getFeatureVariant']>
    let getDistrictForOrgSlug: MockInstance<
      OrganizationsService['getDistrictForOrgSlug']
    >
    let ownerId: number

    const handoffRows = (outreachId: number) =>
      service.prisma.outreachTextHandoff.findMany({
        where: { outreachId },
        orderBy: { sendSeq: 'asc' },
      })

    const seedOwnedSend = async (email = OWNER_EMAIL) => {
      const owner = await service.prisma.user.create({
        data: { email, clerkId: `clerk-${email}` },
      })
      ownerId = owner.id
      const seeded = await seedSend({ ownerId })
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001'), person('p-2', '5551230002')]),
      )
      return {
        ...seeded,
        args: (overrides = {}) =>
          input(seeded.outreach.id, {
            audience: {
              kind: 'savedFilter',
              voterFileFilterId: seeded.filter.id,
            },
            ...overrides,
          }),
      }
    }

    const NOW = new Date('2026-10-01T12:00:00.000Z')

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      variant = 'on'
      getFeatureVariant = vi
        .spyOn(service.app.get(FeaturesService), 'getFeatureVariant')
        .mockImplementation(async () => variant)
      getDistrictForOrgSlug = vi
        .spyOn(service.app.get(OrganizationsService), 'getDistrictForOrgSlug')
        .mockResolvedValue({ ...DISTRICT, state: 'NC' })
    })

    afterEach(() => {
      vi.useRealTimers()
      getFeatureVariant.mockRestore()
      getDistrictForOrgSlug.mockRestore()
    })

    it('writes an api shadow row at 11am local on the send date when the owner is on', async () => {
      const { outreach, args } = await seedOwnedSend()

      const result = await delivery.requestSend(args())

      const rows = await handoffRows(outreach.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        sendSeq: 1,
        handler: 'api',
        mode: 'shadow',
        status: 'queued',
        apiStep: 'pending',
        timeZone: 'US/Eastern',
        sendAt: new Date('2026-10-05T15:00:00.000Z'),
        recipientCsvKey: result.sendKey,
        recipientCount: 2,
      })
      expect(getFeatureVariant).toHaveBeenCalledWith({
        user: expect.objectContaining({ id: ownerId }),
        feature: SERVE_TEXT_SEND_API_FLAG,
      })
      expect(handoffs[0]?.agentHandoff).toEqual({
        handler: 'api',
        mode: 'shadow',
        timeZone: 'US/Eastern',
        sendAt: new Date('2026-10-05T15:00:00.000Z'),
      })
    })

    it('puts 11am in the district’s own zone', async () => {
      const { outreach, args } = await seedOwnedSend()
      getDistrictForOrgSlug.mockResolvedValue({ ...DISTRICT, state: 'CA' })

      await delivery.requestSend(args())

      expect((await handoffRows(outreach.id))[0]).toMatchObject({
        timeZone: 'US/Pacific',
        sendAt: new Date('2026-10-05T18:00:00.000Z'),
      })
    })

    it('keeps a weekend send date', async () => {
      const { outreach, args } = await seedOwnedSend()

      await delivery.requestSend(args({ scheduledLocalDate: '2026-10-03' }))

      expect((await handoffRows(outreach.id))[0]?.sendAt).toEqual(
        new Date('2026-10-03T15:00:00.000Z'),
      )
    })

    it('never dates a row before now when the send date is already past', async () => {
      const { outreach, args } = await seedOwnedSend()
      vi.setSystemTime(new Date('2026-10-20T13:30:00.000Z'))

      await delivery.requestSend(args({ scheduledLocalDate: '2026-10-05' }))

      expect((await handoffRows(outreach.id))[0]?.sendAt).toEqual(
        new Date('2026-10-20T13:30:00.000Z'),
      )
    })

    it.each([
      ['off', 'off'],
      ['unassigned', null],
      ['another variant', 'api_shadow'],
    ])('writes no row when the flag reads %s', async (_label, value) => {
      variant = value
      const { outreach, args } = await seedOwnedSend()

      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(handoffs).toHaveLength(1)
      expect(handoffs[0]?.agentHandoff).toBeUndefined()
    })

    it('writes no row when Amplitude is not configured, which is the unmocked default', async () => {
      getFeatureVariant.mockRestore()
      const { outreach, args } = await seedOwnedSend()

      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(handoffs[0]?.agentHandoff).toBeUndefined()
    })

    it('leaves a staff owner manual even with the flag on', async () => {
      const { outreach, args } = await seedOwnedSend('staff@goodparty.org')

      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(handoffs[0]?.agentHandoff).toBeUndefined()
      expect(getFeatureVariant).not.toHaveBeenCalled()
    })

    it('lets a fixture user reach the flag on a non-prod deploy', async () => {
      appEnvOverrides.IS_NON_PROD_DEPLOY = true
      const { outreach, args } = await seedOwnedSend(
        'qa-0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f+clerk_test@goodparty.org',
      )

      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(1)
    })

    it('keeps a fixture-shaped staff email manual on a prod deploy', async () => {
      appEnvOverrides.IS_NON_PROD_DEPLOY = false
      const { outreach, args } = await seedOwnedSend(
        'qa-0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f+clerk_test@goodparty.org',
      )

      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(getFeatureVariant).not.toHaveBeenCalled()
    })

    it('keeps the plan a job carries and never reads the flag for it', async () => {
      variant = 'off'
      const { outreach, args } = await seedOwnedSend()
      const plan = {
        handler: 'agent' as const,
        mode: 'auto' as const,
        sendAt: new Date('2026-10-05T16:00:00.000Z'),
        timeZone: 'US/Central',
      }

      await delivery.requestSend(args({ agentHandoff: plan }))

      expect(await handoffRows(outreach.id)).toEqual([
        expect.objectContaining({
          handler: 'agent',
          mode: 'auto',
          timeZone: 'US/Central',
          sendAt: plan.sendAt,
          apiStep: null,
        }),
      ])
      expect(getFeatureVariant).not.toHaveBeenCalled()
      expect(handoffs[0]?.agentHandoff).toEqual(plan)
    })

    it('gives a poll expansion its own row, dated now rather than the old send date', async () => {
      const { outreach, args } = await seedOwnedSend()
      await delivery.requestSend(args())
      await service.prisma.outreachPoll.create({
        data: {
          outreachId: outreach.id,
          topic: 'roads',
          audienceKind: PollAudienceKind.sample,
          biasOverridden: false,
        },
      })
      await service.prisma.outreachPollExpansion.create({
        data: {
          outreachId: outreach.id,
          sendSeq: 2,
          textCount: 2,
          status: OutreachStatus.pending,
          approvedAt: new Date(),
          stripeCheckoutSessionId: 'cs_test_expansion_plan',
        },
      })
      const approvedAt = new Date('2026-10-20T13:30:00.000Z')
      vi.setSystemTime(approvedAt)
      vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
        undefined,
      )

      // The job passes the outreach's own date, set days before the expansion.
      await delivery.requestSend(args({ sendSeq: 2 }))

      const [first, expansion] = await handoffRows(outreach.id)
      expect(first).toMatchObject({
        sendSeq: 1,
        handler: 'api',
        sendAt: new Date('2026-10-05T15:00:00.000Z'),
      })
      expect(expansion).toMatchObject({
        sendSeq: 2,
        handler: 'api',
        apiStep: 'pending',
        sendAt: approvedAt,
        recipientCsvKey: `Some/${outreach.id}-2.csv`,
      })
      await service.app.get(OutreachTextHandoffService).markOverdue(approvedAt)
      const [firstAfter, expansionAfter] = await handoffRows(outreach.id)
      expect(firstAfter?.needsHumanAt).not.toBeNull()
      expect(expansionAfter?.needsHumanAt).toBeNull()
    })

    it('keeps one row when the same job is delivered twice', async () => {
      const { outreach, args } = await seedOwnedSend()

      await delivery.requestSend(args())
      await resetToPending(outreach.id)
      await delivery.requestSend(args())

      expect(await handoffRows(outreach.id)).toHaveLength(1)
      expect(handoffs).toHaveLength(2)
    })

    it('posts the api note on the retry when the flag flips off after the row committed', async () => {
      const filesUploadV2 = vi
        .fn()
        .mockRejectedValueOnce(new Error('slack down'))
        .mockResolvedValue(undefined)
      delivery = buildDelivery({
        send: (handoff) =>
          sendTextDeliverySlackMessage(
            { filesUploadV2 } as unknown as WebClient,
            handoff,
          ),
      })
      const { outreach, args } = await seedOwnedSend()

      await expect(delivery.requestSend(args())).rejects.toThrow('slack down')
      expect(await handoffRows(outreach.id)).toHaveLength(1)
      variant = 'off'
      getDistrictForOrgSlug.mockResolvedValue({ ...DISTRICT, state: 'CA' })
      await delivery.requestSend(args())

      const rows = await handoffRows(outreach.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        handler: 'api',
        apiStep: 'pending',
        timeZone: 'US/Eastern',
        sendAt: new Date('2026-10-05T15:00:00.000Z'),
      })
      expect(filesUploadV2).toHaveBeenCalledTimes(2)
      const retried = JSON.stringify(filesUploadV2.mock.calls[1]?.[0].blocks)
      expect(retried).toContain(API_HANDLING_NOTE)
      expect(retried).toContain('timeZone: US/Eastern')
      expect(retried).toContain('sendAt: 2026-10-05T15:00:00.000Z')
    })

    it('falls back to Eastern when the org’s district no longer exists', async () => {
      const { outreach, args } = await seedOwnedSend()
      getDistrictForOrgSlug.mockRejectedValue(
        new NotFoundException('District not found'),
      )

      await delivery.requestSend(args())

      expect((await handoffRows(outreach.id))[0]).toMatchObject({
        handler: 'api',
        timeZone: 'US/Eastern',
        sendAt: new Date('2026-10-05T15:00:00.000Z'),
      })
      expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
    })

    it('hands the claim back and writes no row when the district lookup throws', async () => {
      const { outreach, args } = await seedOwnedSend()
      getDistrictForOrgSlug.mockRejectedValue(new Error('election api down'))

      await expect(delivery.requestSend(args())).rejects.toThrow(
        'election api down',
      )

      expect(await handoffRows(outreach.id)).toHaveLength(0)
      expect(await statusOf(outreach.id)).toBe(OutreachStatus.pending)
      expect(handoffs).toHaveLength(0)
    })

    it('posts the api note to Slack through the real hand-off', async () => {
      const filesUploadV2 = vi.fn().mockResolvedValue(undefined)
      const slackClient = { filesUploadV2 } as unknown as WebClient
      delivery = buildDelivery({
        send: (handoff) => sendTextDeliverySlackMessage(slackClient, handoff),
      })
      const { outreach, args } = await seedOwnedSend()

      await delivery.requestSend(args())

      expect(filesUploadV2).toHaveBeenCalledTimes(1)
      const posted = JSON.stringify(filesUploadV2.mock.calls[0]?.[0].blocks)
      expect(posted).toContain(API_HANDLING_NOTE)
      expect(posted).toContain('handler: api')
      expect(posted).toContain('timeZone: US/Eastern')
      expect(await handoffRows(outreach.id)).toHaveLength(1)
    })

    it('posts no api note for a flag-off send', async () => {
      variant = 'off'
      const filesUploadV2 = vi.fn().mockResolvedValue(undefined)
      delivery = buildDelivery({
        send: (handoff) =>
          sendTextDeliverySlackMessage(
            { filesUploadV2 } as unknown as WebClient,
            handoff,
          ),
      })
      const { args } = await seedOwnedSend()

      await delivery.requestSend(args())

      const posted = JSON.stringify(filesUploadV2.mock.calls[0]?.[0].blocks)
      expect(posted).not.toContain(API_HANDLING_NOTE)
      expect(posted).not.toContain('handler:')
    })
  })

  it('claims the send before resolving, so a cancel cannot race the handoff', async () => {
    const { outreach, filter } = await seedSend()
    // The claim has to land before the first irreversible step, so by the
    // time the audience is being resolved the row is no longer cancelable.
    vi.spyOn(contacts, 'findContactsForFilter').mockImplementation(async () => {
      expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
      return peoplePage([person('p-1', '5551230001')])
    })

    await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(handoffPort.send).toHaveBeenCalledTimes(1)
  })

  // Preview stacks and local machines share serve-analyze-data-dev, and every
  // preview database starts its ids at 1. Without a per-deployment prefix,
  // another stack's 1-1.csv is a cache hit: the send would skip audience
  // resolution and hand THEIR phone numbers to fulfilment under this org.
  it('namespaces the CSV key per deployment so a shared bucket cannot collide', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    // 'Some' is SQS_QUEUE=Some_Queue.fifo in .env.test, stripped of its suffix.
    expect(result.sendKey).toBe(`Some/${outreach.id}-1.csv`)
    expect(vi.mocked(s3.uploadFile).mock.calls[0]?.[2]).toBe(result.sendKey)
  })

  // Checkout prices the audience at draft; this resolution runs up to 30
  // days later against the live list. If it has grown, the send must not
  // reach more people than were paid for.
  it('never hands fulfilment more recipients than were paid for', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([
        person('p-1', '5551230001'),
        person('p-2', '5551230002'),
        person('p-3', '5551230003'),
      ]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        paidRecipientCap: 2,
      }),
    )

    expect(result.recipientCount).toBe(2)
    expect(await recipientRows(outreach.id)).toHaveLength(2)
    const handoff = vi.mocked(handoffPort.send).mock.calls[0]?.[0]
    expect(handoff?.recipientCount).toBe(2)
    expect(handoff?.csv.fileContent.toString().trim().split('\n')).toHaveLength(
      3, // header + 2 recipients
    )
  })

  // A send fully covered by the free-texts offer carries billableTextCount 0.
  // Capping on a zero ceiling would hand fulfilment an empty file for a
  // legitimate send, so a non-positive cap is ignored rather than obeyed.
  it('ignores a zero cap instead of truncating the send to nobody', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001'), person('p-2', '5551230002')]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        paidRecipientCap: 0,
      }),
    )

    expect(result.recipientCount).toBe(2)
    expect(handoffPort.send).toHaveBeenCalledTimes(1)
  })

  it('leaves a shrunken audience alone rather than padding it', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        paidRecipientCap: 10,
      }),
    )

    expect(result.recipientCount).toBe(1)
  })

  it('gives the claim back when the handoff fails, so a retry can run', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )
    vi.mocked(handoffPort.send).mockRejectedValueOnce(new Error('slack down'))

    await expect(
      delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      ),
    ).rejects.toThrow('slack down')

    expect(await statusOf(outreach.id)).toBe(OutreachStatus.pending)
  })

  it('fails the row rather than throwing when the audience resolves empty', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(s3.uploadFile).not.toHaveBeenCalled()
    expect(handoffPort.send).not.toHaveBeenCalled()
    // Terminal, so the caller acks. `pending` would strand it — nothing
    // re-enqueues a pending row, and the history list would keep claiming a
    // human is working a send that will never go out.
    expect(result).toMatchObject({
      audienceResolved: false,
      recipientCount: 0,
      terminalReason: 'send_failed',
    })
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.failed)
  })

  // Same terminal rule as the empty audience: a list this org cannot see is
  // not going to become visible on a redelivery.
  it('fails the row for a saved list that belongs to another organization', async () => {
    const { outreach } = await seedSend()
    await service.prisma.organization.create({
      data: { slug: 'eo-other', ownerId: service.user.id },
    })
    const otherFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'eo-other', name: 'not yours' },
    })

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: otherFilter.id },
      }),
    )

    expect(handoffPort.send).not.toHaveBeenCalled()
    expect(result.terminalReason).toBe('send_failed')
    expect(await statusOf(outreach.id)).toBe(OutreachStatus.failed)
  })

  // The other side of the rule: a handoff that fell over is not a statement
  // about the data, so the claim goes back and the queue gets to retry.
  it('keeps the retry for a transient fault rather than failing the row', async () => {
    const { outreach, filter } = await seedSend()
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([person('p-1', '5551230001')]),
    )
    vi.mocked(handoffPort.send).mockRejectedValueOnce(new Error('slack down'))

    await expect(
      delivery.requestSend(
        input(outreach.id, {
          audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
        }),
      ),
    ).rejects.toThrow('slack down')

    expect(await statusOf(outreach.id)).toBe(OutreachStatus.pending)
  })

  it('still scrubs, loudly, when the opt-out set hits the query limit', async () => {
    appEnvOverrides.MAX_RESOLVED_ID_SET_SIZE = 2
    const { outreach, filter } = await seedSend()
    // Seeding 100k rows is not a test; the limit check is what is under
    // test, so stub the producer at the size that trips it.
    const overCap = ['opted-out-1', 'opted-out-2', 'opted-out-3']
    vi.spyOn(
      service.app.get(ContactInteractionTextService),
      'findOptedOutPersonIds',
    ).mockResolvedValue([...overCap, 'p-optout'])
    vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
      peoplePage([
        person('p-1', '5551230001'),
        person('p-optout', '5551230002'),
      ]),
    )

    const result = await delivery.requestSend(
      input(outreach.id, {
        audience: { kind: 'savedFilter', voterFileFilterId: filter.id },
      }),
    )

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ optedOutCount: overCap.length + 1 }),
      expect.stringContaining('the scrub is still applied'),
    )
    // The send is scrubbed rather than skipped: in-process scrubbing has no
    // vendor id-filter cap to fall foul of.
    expect(result.excludedOptedOutCount).toBe(1)
    expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual([
      'p-1',
    ])
  })

  describe('a claim left behind by a dead worker', () => {
    const MINUTE = 60_000

    const strand = async (
      outreachId: number,
      claimedAt: Date | null,
    ): Promise<void> => {
      await service.prisma.outreach.update({
        where: { id: outreachId },
        data: { status: OutreachStatus.in_progress, sendClaimedAt: claimedAt },
      })
    }

    const retry = (outreachId: number, filterId: number) =>
      delivery.requestSend(
        input(outreachId, {
          audience: { kind: 'savedFilter', voterFileFilterId: filterId },
        }),
      )

    const stampOf = async (outreachId: number) =>
      (
        await service.prisma.outreach.findUniqueOrThrow({
          where: { id: outreachId },
          select: { sendClaimedAt: true },
        })
      ).sendClaimedAt

    beforeEach(() => {
      vi.spyOn(contacts, 'findContactsForFilter').mockResolvedValue(
        peoplePage([person('p-1', '5551230001')]),
      )
    })

    it('stamps the claim it takes', async () => {
      const { outreach, filter } = await seedSend()

      await retry(outreach.id, filter.id)

      expect(await stampOf(outreach.id)).toBeInstanceOf(Date)
    })

    // No age to wait out: the job is grouped per outreach, so a claim its
    // retry finds belongs to an attempt that died or expired.
    it('re-claims a claim with no recipients and hands off once', async () => {
      const { outreach, filter } = await seedSend()
      const old = new Date(Date.now() - 1000)
      await strand(outreach.id, old)

      const result = await retry(outreach.id, filter.id)

      expect(result.terminalReason).toBeUndefined()
      expect(result.recipientCount).toBe(1)
      expect(handoffs).toHaveLength(1)
      expect((await recipientRows(outreach.id)).map((r) => r.personId)).toEqual(
        ['p-1'],
      )
      expect((await stampOf(outreach.id))?.getTime()).toBeGreaterThan(
        old.getTime(),
      )

      const again = await retry(outreach.id, filter.id)
      expect(again.terminalReason).toBe('not_sendable')
      expect(handoffs).toHaveLength(1)
    })

    it('lets only one of two concurrent retries win', async () => {
      const { outreach, filter } = await seedSend()
      await strand(outreach.id, new Date(Date.now() - 10 * MINUTE))

      const results = await Promise.all([
        retry(outreach.id, filter.id),
        retry(outreach.id, filter.id),
      ])

      expect(
        results.filter((r) => r.terminalReason === undefined),
      ).toHaveLength(1)
      expect(handoffs).toHaveLength(1)
    })

    it('refuses a re-claim written after this retry began', async () => {
      const { outreach, filter } = await seedSend()
      await strand(outreach.id, new Date(Date.now() - 10 * MINUTE))

      const funding = service.app.get(OutreachTextSendFundingService)
      const check = funding.check.bind(funding)
      const laterAtCheck = Promise.withResolvers<void>()
      const laterGate = Promise.withResolvers<void>()
      vi.spyOn(funding, 'check').mockImplementationOnce(
        async (outreachId, sendSeq) => {
          laterAtCheck.resolve()
          await laterGate.promise
          return check(outreachId, sendSeq)
        },
      )
      const firstReclaimed = Promise.withResolvers<void>()
      const firstGate = Promise.withResolvers<void>()
      vi.spyOn(contacts, 'findContactsForFilter').mockImplementationOnce(
        async () => {
          firstReclaimed.resolve()
          await firstGate.promise
          return peoplePage([person('p-1', '5551230001')])
        },
      )

      // The later retry starts first and parks before its claim; the first
      // re-claims the stranded row and parks before writing recipients. The
      // later one then reads that fresh stamp, which is not abandoned.
      const later = retry(outreach.id, filter.id)
      await laterAtCheck.promise
      const first = retry(outreach.id, filter.id)
      await firstReclaimed.promise
      laterGate.resolve()
      const laterResult = await later
      firstGate.resolve()
      const firstResult = await first

      expect(laterResult.terminalReason).toBe('not_sendable')
      expect(firstResult.terminalReason).toBeUndefined()
      expect(handoffs).toHaveLength(1)
    })

    it('leaves a claim with no stamp alone', async () => {
      const { outreach, filter } = await seedSend()
      await strand(outreach.id, null)

      const result = await retry(outreach.id, filter.id)

      expect(result.terminalReason).toBe('not_sendable')
      expect(handoffs).toHaveLength(0)
    })

    it('never re-posts a send that already wrote its recipients', async () => {
      const { outreach, filter } = await seedSend()
      await retry(outreach.id, filter.id)
      expect(handoffs).toHaveLength(1)
      const old = new Date(Date.now() - 10 * MINUTE)
      await strand(outreach.id, old)

      const result = await retry(outreach.id, filter.id)

      expect(result.terminalReason).toBe('not_sendable')
      expect(handoffs).toHaveLength(1)
      expect(await stampOf(outreach.id)).toEqual(old)
    })

    it('never re-posts a send that already has a hand-off row', async () => {
      const { outreach, filter } = await seedSend()
      const old = new Date(Date.now() - 10 * MINUTE)
      await strand(outreach.id, old)
      await service.prisma.outreachTextHandoff.create({
        data: {
          outreachId: outreach.id,
          sendSeq: 1,
          handler: 'agent',
          mode: 'shadow',
          sendAt: new Date(),
          timeZone: 'America/New_York',
        },
      })

      const result = await retry(outreach.id, filter.id)

      expect(result.terminalReason).toBe('not_sendable')
      expect(handoffs).toHaveLength(0)
    })

    it('does not post when its own claim was re-claimed mid-send', async () => {
      const { outreach, filter } = await seedSend()
      const thief = new Date(Date.now() + MINUTE)
      s3.uploadFile.mockImplementationOnce(
        async (bucket: string, body: string, key: string) => {
          await service.prisma.outreach.update({
            where: { id: outreach.id },
            data: { sendClaimedAt: thief },
          })
          s3.objects.set(`${bucket}/${key}`, body)
          return `https://${bucket}/${key}`
        },
      )

      await expect(retry(outreach.id, filter.id)).rejects.toThrow(
        'lost its claim',
      )

      expect(handoffs).toHaveLength(0)
      expect(await statusOf(outreach.id)).toBe(OutreachStatus.in_progress)
      expect(await stampOf(outreach.id)).toEqual(thief)
    })
  })
})
