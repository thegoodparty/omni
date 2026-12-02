import { describe, expect, it } from 'vitest'
import { useTestService } from '@/test-service'
import {
  DoorKnockOutcome,
  OutreachEmailRecipientStatus,
  OutreachType,
  Prisma,
} from '@/generated/prisma'

const service = useTestService()

let seq = 0

const seedCampaign = async (
  data: Prisma.CampaignUncheckedCreateInput['data'] = {},
) => {
  seq += 1
  const slug = `voter-contacts-${seq}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      slug,
      organizationSlug: slug,
      userId: service.user.id,
      data,
    },
  })
}

const getVoterContacts = (slug: string) =>
  service.client.get('/v1/campaigns/mine/voter-contacts', {
    headers: { 'x-organization-slug': slug },
  })

const seedDeliveredEmails = async (
  campaign: { id: number; organizationSlug: string },
  statuses: OutreachEmailRecipientStatus[],
) => {
  const sender = await service.prisma.outreachEmailSender.create({
    data: {
      organizationSlug: campaign.organizationSlug,
      localPart: `voter-contacts.${campaign.id}`,
      displayName: 'Dana Ortiz',
      forwardToEmail: 'dana@danaortiz.example',
    },
  })
  const outreach = await service.prisma.outreach.create({
    data: {
      outreachType: OutreachType.email,
      campaignId: campaign.id,
      organizationSlug: campaign.organizationSlug,
      email: {
        create: {
          senderId: sender.id,
          goal: 'Introduce Dana',
          layout: 'newsletter',
          theme: 'classic_blue',
          subject: 'Meet Dana',
          body: 'Hi',
        },
      },
    },
    include: { email: true },
  })
  await service.prisma.outreachEmailRecipient.createMany({
    data: statuses.map((status, i) => ({
      outreachEmailId: outreach.email!.id,
      senderId: sender.id,
      email: `voter${i}@example.com`,
      status,
    })),
  })
}

describe('GET /v1/campaigns/mine/voter-contacts', () => {
  it('is all zeros for a campaign with nothing sent or recorded', async () => {
    const campaign = await seedCampaign()

    const res = await getVoterContacts(campaign.slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({ sent: 0, recorded: 0, total: 0 })
  })

  it('counts every interaction row, delivered emails and recorded contacts, without social views', async () => {
    const campaign = await seedCampaign({
      reportedVoterGoals: {
        doorKnocking: 10,
        text: 5,
        socialMedia: 5000,
        digital: 700,
        digitalAds: 900,
        yardSigns: 40,
      },
    })
    const org = campaign.organizationSlug
    const occurredAt = new Date('2026-11-20T15:00:00Z')
    await service.prisma.contactInteractionText.createMany({
      data: ['p1', 'p2', 'p3'].map((personId) => ({
        organizationSlug: org,
        personId,
        occurredAt,
      })),
    })
    await service.prisma.contactInteractionRobocall.create({
      data: { organizationSlug: org, personId: 'p1', occurredAt },
    })
    await service.prisma.contactInteractionDoorKnock.createMany({
      data: [
        {
          organizationSlug: org,
          personId: 'p4',
          occurredAt,
          outcome: DoorKnockOutcome.answered,
        },
        {
          organizationSlug: org,
          personId: 'p5',
          occurredAt,
          outcome: DoorKnockOutcome.not_home,
        },
      ],
    })
    await seedDeliveredEmails(campaign, [
      OutreachEmailRecipientStatus.delivered,
      OutreachEmailRecipientStatus.delivered,
      OutreachEmailRecipientStatus.bounced,
      OutreachEmailRecipientStatus.queued,
    ])

    const res = await getVoterContacts(campaign.slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({ sent: 8, recorded: 15, total: 23 })
  })

  it('rounds old fractional recorded counts down and ignores negatives', async () => {
    const campaign = await seedCampaign({
      reportedVoterGoals: { doorKnocking: 10.7, text: 4.5, calls: -3 },
    })

    const res = await getVoterContacts(campaign.slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({ sent: 0, recorded: 14, total: 14 })
  })

  it('caps a huge recorded count and skips values that are not numbers', async () => {
    const campaign = await seedCampaign()
    // Typed writes can't store these, so put them in the way old data has them.
    const data = JSON.stringify({
      reportedVoterGoals: { doorKnocking: 1e21, text: '5', calls: true },
    })
    await service.prisma
      .$executeRaw`UPDATE campaign SET data = ${data}::jsonb WHERE id = ${campaign.id}`

    const res = await getVoterContacts(campaign.slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      sent: 0,
      recorded: Number.MAX_SAFE_INTEGER,
      total: Number.MAX_SAFE_INTEGER,
    })
  })

  it("leaves out another organization's contacts", async () => {
    const campaign = await seedCampaign()
    const other = await seedCampaign()
    await service.prisma.contactInteractionText.create({
      data: {
        organizationSlug: other.organizationSlug,
        personId: 'p1',
        occurredAt: new Date('2026-11-20T15:00:00Z'),
      },
    })

    const res = await getVoterContacts(campaign.slug)

    expect(res.data).toEqual({ sent: 0, recorded: 0, total: 0 })
  })
})
