import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RaceFull } from '@goodparty_org/contracts'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { ElectionsService } from '@/elections/services/elections.service'
import { RacesService } from '@/elections/services/races.service'
import { useTestService } from '@/test-service'

// campaignRaceBackfill at the edge: dispatched as staff dispatch it from
// gp-admin, run by the real worker, judged by the stored campaign. Only the two
// reads that leave the process are stubbed: the election database (which no
// test has) and BallotReady.
const service = useTestService({ jobs: true })

const FROM = 'br-race-hash-2027'
const TO = 'br-race-hash-2028'
const POSITION = 'br-position-council-4'

const OLD_DETAILS = {
  raceId: FROM,
  electionId: 'election-2027',
  electionDate: '2027-11-02',
  state: 'FL',
  city: 'Miami',
  officeTermLength: '4 years',
  ballotLevel: 'CITY',
  partisanType: 'nonpartisan',
  hasPrimary: true,
  primaryElectionDate: '2027-08-17',
  primaryElectionId: 'primary-2027',
  filingPeriodsStart: '2027-06-01',
  filingPeriodsEnd: '2027-06-15',
  // Not from the race: must survive the move.
  party: 'Independent',
  otherOffice: 'kept',
}

// BallotReady's 2028 race has no primary and no filing window published yet.
const liveRace: RaceFull = {
  id: TO,
  position: {
    id: POSITION,
    name: 'Miami City Council - District 4',
    level: 'CITY',
    partisanType: 'nonpartisan',
    hasPrimary: false,
    electionFrequencies: [{ frequency: [4] }],
  },
  election: { id: 'election-2028', electionDay: '2028-11-07', state: 'FL' },
  filingPeriods: [],
  city: 'Miami',
}

const seedCampaign = async (details: Record<string, unknown> = OLD_DETAILS) => {
  const org = await service.prisma.organization.create({
    data: {
      slug: `campaign-org-backfill-${Date.now()}`,
      ownerId: service.user.id,
    },
  })
  return service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `backfill-${Date.now()}`,
      details,
      organizationSlug: org.slug,
    },
  })
}

const dispatch = (data: unknown) =>
  service.client.post('/v1/admin/jobs/campaignRaceBackfill', { data })

describe('campaignRaceBackfill', () => {
  beforeEach(() => {
    vi.spyOn(
      service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
      'verifyM2MToken',
    ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
    service.client.defaults.headers.Authorization = 'Bearer mt_test'

    vi.spyOn(CrmCampaignsService.prototype, 'trackCampaign').mockResolvedValue(
      undefined,
    )
    vi.spyOn(
      service.app.get(ElectionsService),
      'getRaceStateByBrHashId',
    ).mockImplementation((hash: string) =>
      Promise.resolve(
        hash === FROM
          ? {
              isMissingUpstream: true,
              electionDate: '2027-11-02',
              brPositionId: POSITION,
            }
          : {
              isMissingUpstream: false,
              electionDate: '2028-11-07',
              brPositionId: POSITION,
            },
      ),
    )
    vi.spyOn(
      service.app.get(RacesService),
      'getRaceByPositionAndDate',
    ).mockResolvedValue(liveRace)
  })

  it('moves the campaign to the replacement race and drops the old race fields it lacks', async () => {
    const campaign = await seedCampaign()

    const res = await dispatch({
      dryRun: false,
      moves: [{ campaignId: campaign.id, fromRaceId: FROM, toRaceId: TO }],
    })
    await service.jobs.settle()

    expect(res.status).toBe(HttpStatus.ACCEPTED)
    const stored = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    // The new race's fields, plus what was never the race's.
    expect(stored.details).toMatchObject({
      raceId: TO,
      electionId: 'election-2028',
      electionDate: '2028-11-07',
      state: 'FL',
      city: 'Miami',
      officeTermLength: '4 years',
      ballotLevel: 'CITY',
      partisanType: 'nonpartisan',
      hasPrimary: false,
      party: 'Independent',
      otherOffice: 'kept',
    })
    // The 2027 race's primary and filing window are gone, not carried over.
    for (const key of [
      'primaryElectionDate',
      'primaryElectionId',
      'filingPeriodsStart',
      'filingPeriodsEnd',
    ]) {
      expect(stored.details).not.toHaveProperty(key)
    }
  })

  it('writes nothing on a dry run', async () => {
    const campaign = await seedCampaign()

    await dispatch({
      dryRun: true,
      moves: [{ campaignId: campaign.id, fromRaceId: FROM, toRaceId: TO }],
    })
    await service.jobs.settle()

    const stored = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(stored.details).toMatchObject(OLD_DETAILS)
  })

  it('leaves a campaign whose race is no longer the listed one', async () => {
    const userPick = { ...OLD_DETAILS, raceId: 'race-the-user-picked' }
    const campaign = await seedCampaign(userPick)

    await dispatch({
      dryRun: false,
      moves: [{ campaignId: campaign.id, fromRaceId: FROM, toRaceId: TO }],
    })
    await service.jobs.settle()

    const stored = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(stored.details).toMatchObject(userPick)
  })

  it('re-running the same list moves nothing twice', async () => {
    const campaign = await seedCampaign()
    const moves = [{ campaignId: campaign.id, fromRaceId: FROM, toRaceId: TO }]

    await dispatch({ dryRun: false, moves })
    await service.jobs.settle()
    const once = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    await dispatch({ dryRun: false, moves })
    await service.jobs.settle()
    const twice = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })

    expect(twice.details).toEqual(once.details)
    expect(twice.updatedAt).toEqual(once.updatedAt)
  })
})
