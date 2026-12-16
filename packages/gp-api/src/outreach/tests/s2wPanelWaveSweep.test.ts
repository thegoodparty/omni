import {
  BadGatewayException,
  ForbiddenException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common'
import { FOLLOW_UP_BUSINESS_DAYS } from '@goodparty_org/contracts'
import {
  addBusinessDays,
  addDays,
  addHours,
  format,
  max,
  parseISO,
} from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { Readable } from 'stream'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest'
import { AnalyticsService } from '@/analytics/analytics.service'
import {
  OutreachHandoffApiStep,
  OutreachHandoffHandler,
  OutreachStatus,
  OutreachType,
  Prisma,
  VendorMockVendor,
} from '@/generated/prisma'
import {
  appEnvOverrides,
  disableVendorCrons,
  useAppEnvOverrides,
} from '@/shared/test-utils/appEnvOverrides'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import { useTestService } from '@/test-service'
import { VendorMockRecordService } from '@/vendorMocks/vendorMockRecord.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import * as templatesConfig from '@/vendors/scaleToWin/config/templates.config'
import { ScaleToWinBaseConfig } from '@/vendors/scaleToWin/config/scaleToWinBaseConfig'
import type { ScaleToWinCampaignStatus } from '@/vendors/scaleToWin/schemas/scaleToWinCampaign.schema'
import { ScaleToWinCampaignService } from '@/vendors/scaleToWin/services/scaleToWinCampaign.service'
import { ScaleToWinContactsService } from '@/vendors/scaleToWin/services/scaleToWinContacts.service'
import {
  ScaleToWinApiError,
  ScaleToWinHttpService,
} from '@/vendors/scaleToWin/services/scaleToWinHttp.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import * as handoffMetrics from '../observability/managedPanelHandoff.metrics'
import { OutreachPanelRepliesService } from '../services/outreachPanelReplies.service'
import { OutreachSendDateService } from '../services/outreachSendDate.service'
import { roundTwoDrawCutoff } from '../services/outreachServeSmsCreate.service'
import { S2wPanelWaveSweepService } from '../services/s2wPanelWaveSweep.service'

useAppEnvOverrides({
  IS_NON_PROD_DEPLOY: true,
  VENDOR_MODE: 'mock',
  VENDOR_CRONS_ENABLED: true,
})

const service = useTestService({ jobs: true })

const SEND_AT = new Date('2026-12-01T19:00:00Z')
const MOCK_CAMPAIGNS =
  '/v1/vendor-mocks/scaleToWin/subaccounts/mock-subaccount/campaigns'
const MOCK_AUTH = {
  headers: {
    Authorization: `Basic ${Buffer.from('mock-key-id:mock-key-secret').toString(
      'base64',
    )}`,
  },
}

let slug: string
let slackMessage: Mock<SlackService['message']>
let track: Mock<AnalyticsService['track']>

const sweeper = () => service.app.get(S2wPanelWaveSweepService)

beforeEach(async () => {
  vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
  slug = `eo-s2w-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { organizationSlug: slug, userId: service.user.id },
  })
  slackMessage = vi.fn<SlackService['message']>().mockResolvedValue(undefined)
  vi.spyOn(service.app.get(SlackService), 'message').mockImplementation(
    slackMessage,
  )
  track = vi
    .fn<AnalyticsService['track']>()
    .mockResolvedValue({ event: 'tracked', userId: 'tracked' })
  vi.spyOn(service.app.get(AnalyticsService), 'track').mockImplementation(track)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const handoff = async (
  data: Partial<Prisma.OutreachTextHandoffUncheckedCreateInput> = {},
) => {
  const outreach = await service.prisma.outreach.create({
    data: {
      organizationSlug: slug,
      campaignId: null,
      outreachType: OutreachType.text,
      status: OutreachStatus.pending,
      textCount: 50,
    },
  })
  return service.prisma.outreachTextHandoff.create({
    data: {
      outreachId: outreach.id,
      handler: OutreachHandoffHandler.api,
      apiStep: OutreachHandoffApiStep.pending,
      mode: 'shadow',
      sendAt: SEND_AT,
      timeZone: 'America/Chicago',
      ...data,
    },
  })
}

const reload = (id: string) =>
  service.prisma.outreachTextHandoff.findUniqueOrThrow({ where: { id } })

const erroredEvents = () =>
  track.mock.calls.filter(
    ([, event]) => event === EVENTS.Contacts.CivicPanelWaveErrored,
  )

const waveSentEvents = () =>
  track.mock.calls.filter(
    ([, event]) => event === EVENTS.Contacts.CivicPanelWaveSent,
  )

// The real client, pointed at the test app's own Scale to Win mock: the test
// app listens on a random port while vendorBaseUrl points at localhost:3000,
// so the origin is the one thing substituted.
const useMockOrigin = () => {
  const origin = String(service.client.defaults.baseURL)
  vi.spyOn(ScaleToWinBaseConfig.prototype, 'baseUrl', 'get').mockReturnValue(
    `${origin}/v1/vendor-mocks/scaleToWin`,
  )
  return origin
}

const managedWave = async (outreachId: number) => {
  const existing = await service.prisma.managedPanelWave.findFirst({
    where: { outreach: { id: outreachId } },
  })
  if (existing) return existing
  const enrollment = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      inviteMessage: 'Join my civic panel.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 3,
    },
  })
  const wave = await service.prisma.managedPanelWave.create({
    data: { enrollmentId: enrollment.id, wave: 2, sentAt: new Date() },
  })
  await service.prisma.outreach.update({
    where: { id: outreachId },
    data: { managedPanelWaveId: wave.id },
  })
  return wave
}

describe('S2wPanelWaveSweepService.transition', () => {
  it('lets one of two concurrent moves from the same step win', async () => {
    const row = await handoff()

    const results = await Promise.all([
      sweeper().transition(
        row.id,
        OutreachHandoffApiStep.pending,
        OutreachHandoffApiStep.created,
        { apiCampaignId: 'campaign-a' },
      ),
      sweeper().transition(
        row.id,
        OutreachHandoffApiStep.pending,
        OutreachHandoffApiStep.created,
        { apiCampaignId: 'campaign-b' },
      ),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    const after = await reload(row.id)
    expect(after.apiStep).toBe(OutreachHandoffApiStep.created)
    expect(after.apiCampaignId).toBe(results[0] ? 'campaign-a' : 'campaign-b')
  })

  it('never moves a row a person has', async () => {
    const row = await handoff({
      needsHumanAt: new Date(),
      needsHumanReason: 'pending_FORBIDDEN',
    })

    expect(
      await sweeper().transition(
        row.id,
        OutreachHandoffApiStep.pending,
        OutreachHandoffApiStep.created,
      ),
    ).toBe(false)
    expect((await reload(row.id)).apiStep).toBe(OutreachHandoffApiStep.pending)
  })
})

describe('S2wPanelWaveSweepService.stop', () => {
  it('announces a row stopped twice only once', async () => {
    const enrollment = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Join my civic panel.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 3,
      },
    })
    const wave = await service.prisma.managedPanelWave.create({
      data: { enrollmentId: enrollment.id, wave: 2 },
    })
    const row = await handoff({ apiStep: OutreachHandoffApiStep.loading })
    await service.prisma.outreach.update({
      where: { id: row.outreachId },
      data: { managedPanelWaveId: wave.id },
    })

    const results = await Promise.all([
      sweeper().stop(row, 'count_mismatch', {
        adminUrl: 'https://app.scaletowin.com/campaigns/c-1',
      }),
      sweeper().stop(row, 'count_mismatch'),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    const after = await reload(row.id)
    expect(after.needsHumanAt).not.toBeNull()
    expect(after.needsHumanReason).toBe('count_mismatch')
    expect(after.apiStep).toBe(OutreachHandoffApiStep.loading)

    expect(slackMessage).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(slackMessage.mock.calls[0]?.[0])
    expect(text).toContain(`Outreach: ${row.outreachId}`)
    expect(text).toContain('Wave: 2')
    expect(text).toContain('Step: loading')
    expect(text).toContain('Reason: count_mismatch')

    await vi.waitFor(() => expect(erroredEvents()).toHaveLength(1))
    expect(erroredEvents()[0]?.[2]).toMatchObject({
      organizationSlug: slug,
      wave: 2,
      handoff: 'api',
      step: OutreachHandoffApiStep.loading,
      errorCode: 'count_mismatch',
    })
  })
})

describe('s2wPanelWaveSweep', () => {
  it('stops a row on a client error and moves on to the next', async () => {
    const failing = await handoff()
    const next = await handoff({
      sendAt: new Date('2026-12-02T19:00:00Z'),
    })
    const build = vi
      .spyOn(sweeper(), 'buildCampaign')
      .mockImplementation(async (row) => {
        if (row.id === failing.id) {
          throw new ScaleToWinApiError(
            'Scale to Win copy failed (400 VALIDATION_ERROR)',
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
          )
        }
      })

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(build.mock.calls.map(([row]) => row.id)).toEqual([
      failing.id,
      next.id,
    ])
    const after = await reload(failing.id)
    expect(after.needsHumanReason).toBe('pending_VALIDATION_ERROR')
    expect((await reload(next.id)).needsHumanAt).toBeNull()
    expect(slackMessage).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(erroredEvents()).toHaveLength(1))
    expect(erroredEvents()[0]?.[2]).toMatchObject({
      step: OutreachHandoffApiStep.pending,
      errorCode: 'VALIDATION_ERROR',
    })
  })

  it('fails the run on a throttle and leaves the row to the retry', async () => {
    const row = await handoff()
    vi.spyOn(sweeper(), 'buildCampaign').mockRejectedValue(
      new ScaleToWinApiError(
        'Scale to Win copy failed (429)',
        HttpStatus.TOO_MANY_REQUESTS,
        undefined,
      ),
    )

    const { deadLetters } = await service.jobs.runSchedule(
      's2wPanelWaveSweep',
      { allowDeadLetters: true },
    )

    expect(deadLetters).toEqual([
      expect.objectContaining({ name: 's2wPanelWaveSweep' }),
    ])
    expect((await reload(row.id)).needsHumanAt).toBeNull()
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('moves the rows behind a server error, then fails the run', async () => {
    const failing = await handoff()
    const next = await handoff({
      sendAt: new Date('2026-12-02T19:00:00Z'),
    })
    const build = vi
      .spyOn(sweeper(), 'buildCampaign')
      .mockImplementation(async (row) => {
        if (row.id === failing.id) {
          throw new ScaleToWinApiError(
            'Scale to Win copy failed (503)',
            HttpStatus.SERVICE_UNAVAILABLE,
            undefined,
          )
        }
      })
    const steps = vi.spyOn(handoffMetrics, 'recordManagedPanelHandoffApiSteps')

    const { deadLetters } = await service.jobs.runSchedule(
      's2wPanelWaveSweep',
      { allowDeadLetters: true },
    )

    expect(build.mock.calls.map(([row]) => row.id)).toContain(next.id)
    expect(steps).toHaveBeenCalled()
    expect(deadLetters).toEqual([
      expect.objectContaining({
        name: 's2wPanelWaveSweep',
        error: expect.stringContaining(failing.id),
      }),
    ])
    expect(deadLetters[0]?.error).not.toContain(next.id)
    expect((await reload(failing.id)).needsHumanAt).toBeNull()
    expect(slackMessage).not.toHaveBeenCalled()
  })

  it('only watches a needs-human row and writes nothing to Scale to Win', async () => {
    useMockOrigin()
    const copied = await service.client.post(
      `${MOCK_CAMPAIGNS}/7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f/copy`,
      {
        name: 'Panel wave #1',
        contactFields: [],
        scriptVariants: [{ script: 'Hi {{first_name}}' }],
        sendingPhoneNumber: '+16122388359',
      },
      MOCK_AUTH,
    )
    expect(copied.status).toBe(HttpStatus.OK)
    const campaignId: string = copied.data.id
    const records = service.app.get(VendorMockRecordService)
    const before = await records.findOne(
      VendorMockVendor.scale_to_win,
      'campaign',
      campaignId,
    )
    const row = await handoff({
      apiStep: OutreachHandoffApiStep.created,
      apiCampaignId: campaignId,
      needsHumanAt: new Date(),
      needsHumanReason: 'hours_mismatch',
    })
    const watch = vi.spyOn(sweeper(), 'watchNeedsHuman')
    const load = vi.spyOn(sweeper(), 'loadContacts')

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(watch.mock.calls.map(([watched]) => watched.id)).toEqual([row.id])
    expect(load).not.toHaveBeenCalled()
    const after = await records.findOne(
      VendorMockVendor.scale_to_win,
      'campaign',
      campaignId,
    )
    expect(after?.requests).toEqual(before?.requests)
    expect(
      await service.prisma.vendorMockRecord.count({
        where: { vendor: VendorMockVendor.scale_to_win },
      }),
    ).toBe(1)
    expect((await reload(row.id)).apiStep).toBe(OutreachHandoffApiStep.created)
  })

  it('leaves sent, agent and manual rows alone', async () => {
    await handoff({ apiStep: OutreachHandoffApiStep.sent })
    await handoff({ handler: OutreachHandoffHandler.agent, apiStep: null })
    const step = vi.spyOn(sweeper(), 'buildCampaign')
    const watch = vi.spyOn(sweeper(), 'watchNeedsHuman')

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(step).not.toHaveBeenCalled()
    expect(watch).not.toHaveBeenCalled()
  })

  it('reports how many api rows sit at each step', async () => {
    const gauge = vi.spyOn(handoffMetrics, 'recordManagedPanelHandoffApiSteps')
    await handoff()
    await handoff()
    await handoff({ apiStep: OutreachHandoffApiStep.loading })
    await handoff({ handler: OutreachHandoffHandler.agent, apiStep: null })

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(gauge).toHaveBeenCalledWith({
      pending: 2,
      created: 0,
      loading: 1,
      checked: 0,
      starting: 0,
      ready: 0,
      sending: 0,
      sent: 0,
    })
  })

  it('does nothing on a preview stack', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'preview')
    const row = await handoff()
    const step = vi
      .spyOn(sweeper(), 'buildCampaign')
      .mockRejectedValue(
        new ScaleToWinApiError(
          'copy failed',
          HttpStatus.FORBIDDEN,
          'FORBIDDEN',
        ),
      )

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(step).not.toHaveBeenCalled()
    expect(await reload(row.id)).toEqual(row)
  })

  it('does nothing on dev put back in live vendor mode', async () => {
    disableVendorCrons()
    await handoff()
    const step = vi.spyOn(sweeper(), 'buildCampaign')

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(step).not.toHaveBeenCalled()
  })

  it('skips the whole run, stopping no row, when the keys are unset', async () => {
    appEnvOverrides.VENDOR_MODE = 'live'
    vi.stubEnv('S2W_API_KEY_ID', '')
    vi.stubEnv('S2W_API_KEY_SECRET', '')
    vi.stubEnv('S2W_SUBACCOUNT_ID', '')
    const pending = await handoff()
    const stopped = await handoff({
      apiStep: OutreachHandoffApiStep.checked,
      apiCampaignId: 'campaign-1',
      needsHumanAt: new Date(),
      needsHumanReason: 'hours_mismatch',
    })
    const build = vi.spyOn(sweeper(), 'buildCampaign')
    const watch = vi.spyOn(sweeper(), 'watchNeedsHuman')
    const gauge = vi.spyOn(handoffMetrics, 'recordManagedPanelHandoffApiSteps')

    await service.jobs.runSchedule('s2wPanelWaveSweep')

    expect(build).not.toHaveBeenCalled()
    expect(watch).not.toHaveBeenCalled()
    expect(await reload(pending.id)).toEqual(pending)
    expect(await reload(stopped.id)).toEqual(stopped)
    expect(slackMessage).not.toHaveBeenCalled()
    expect(erroredEvents()).toHaveLength(0)
    expect(gauge).toHaveBeenCalled()
  })
})

describe('s2wPanelWaveSweep build, load and check', () => {
  const TEMPLATE_ID = '0b0e7d6a-3f0e-4f3c-9a51-2d1c6f4b8e10'
  const MESSAGE = 'Hi {{first_name}}, join my panel. Reply STOP to opt out.'
  const CSV = [
    'cellPhone,first_name,last_name',
    '+15555550101,Ada,One',
    '+15555550102,Bo,Two',
    '+15555550103,Cy,Three',
    '+15555550104,Di,Four',
  ].join('\n')
  const RECIPIENTS = 4
  const NO_SKIPS = {
    nInvalid: 0,
    nDuplicates: 0,
    nOptOuts: 0,
    nNotSubscribed: 0,
    nLandlines: 0,
    nFilteredOut: 0,
  }

  let records: VendorMockRecordService
  let campaigns: ScaleToWinCampaignService
  let image: { contentType: string; contentLength: number }
  let presignThroughMock: ScaleToWinContactsService['presignedPut']

  beforeEach(async () => {
    vi.stubEnv('OUTREACH_TEXT_CSVS_BUCKET', 'outreach-text-csvs-test')
    vi.stubEnv('S2W_PREVIEW_PHONE', '+15555550199')
    records = service.app.get(VendorMockRecordService)
    campaigns = service.app.get(ScaleToWinCampaignService)
    const origin = useMockOrigin()
    const contacts = service.app.get(ScaleToWinContactsService)
    const presignedPut = contacts.presignedPut.bind(contacts)
    presignThroughMock = async (input) => {
      const presigned = await presignedPut(input)
      const { pathname } = new URL(presigned.signedPutUrl)
      return { ...presigned, signedPutUrl: `${origin}${pathname}` }
    }
    vi.spyOn(contacts, 'presignedPut').mockImplementation(presignThroughMock)
    await records.seedScaleToWinTemplate(TEMPLATE_ID, {
      timezone: 'America/Chicago',
      start: '09:00:00',
      end: '20:00:00',
    })
    vi.spyOn(templatesConfig, 'resolveTemplateCampaignId').mockImplementation(
      (zone) => (zone === 'US/Central' ? TEMPLATE_ID : null),
    )
    image = { contentType: 'image/png', contentLength: 2048 }
    vi.spyOn(
      service.app.get(S3Service),
      'getFileStreamWithLength',
    ).mockImplementation((bucket) =>
      Promise.resolve(
        bucket === ASSET_DOMAIN
          ? {
              body: Readable.from([Buffer.alloc(image.contentLength)]),
              ...image,
            }
          : {
              body: Readable.from([CSV]),
              contentLength: Buffer.byteLength(CSV),
            },
      ),
    )
  })

  // A panel wave, the sweep's original and still its main case. The
  // non-panel sends build their own rows below.
  const wave = async (
    data: Partial<Prisma.OutreachTextHandoffUncheckedCreateInput> = {},
    message = MESSAGE,
  ) => {
    const row = await handoff({
      timeZone: 'US/Central',
      recipientCsvKey: 'test/1-1.csv',
      recipientCount: RECIPIENTS,
      ...data,
    })
    await service.prisma.outreach.update({
      where: { id: row.outreachId },
      data: { message },
    })
    await managedWave(row.outreachId)
    return row
  }

  const sweep = () => service.jobs.runSchedule('s2wPanelWaveSweep')

  const campaignIdOf = (row: { apiCampaignId: string | null }) => {
    if (!row.apiCampaignId) throw new Error('The row has no campaign id')
    return row.apiCampaignId
  }

  const campaignRoutes = async (campaignId: string) => {
    const record = await records.findOne(
      VendorMockVendor.scale_to_win,
      'campaign',
      campaignId,
    )
    const requests = Array.isArray(record?.requests) ? record.requests : []
    return requests.map((request) =>
      request && typeof request === 'object' && 'route' in request
        ? request.route
        : null,
    )
  }

  const stoppedWith = async (id: string, reason: string) => {
    const after = await reload(id)
    expect(after.needsHumanReason).toBe(reason)
    expect(after.needsHumanAt).not.toBeNull()
    return after
  }

  const lastSlackText = () =>
    JSON.stringify(slackMessage.mock.calls.at(-1)?.[0])

  // Runs the pending and created steps, leaving the row at loading.
  const toLoading = async () => {
    const row = await wave()
    await sweep()
    await sweep()
    const loading = await reload(row.id)
    expect(loading.apiStep).toBe(OutreachHandoffApiStep.loading)
    return loading
  }

  const setLoadJob = (
    row: { apiCampaignId: string | null },
    status: 'FAILED' | 'INTERRUPTED',
  ) =>
    records.patchState(
      VendorMockVendor.scale_to_win,
      'campaign',
      campaignIdOf(row),
      { loadJob: { status, rowCount: RECIPIENTS } },
    )

  it('builds, loads and checks a wave over three runs, never sending', async () => {
    const start = vi.spyOn(campaigns, 'start')
    const sendFull = vi.spyOn(campaigns, 'sendFull')
    const row = await wave()

    await sweep()
    const created = await reload(row.id)
    expect(created.apiStep).toBe(OutreachHandoffApiStep.created)
    expect(created.sendingPhoneNumber).toMatch(/^\+1\d{10}$/)
    const campaignId = campaignIdOf(created)
    const copied = await campaigns.get(campaignId)
    expect(copied.scriptVariants).toEqual([{ script: MESSAGE }])
    expect(copied.name).toContain(
      `{Serve-Civic Panel} Panel wave #${row.outreachId} - `,
    )

    await sweep()
    expect((await reload(row.id)).apiStep).toBe(OutreachHandoffApiStep.loading)

    await sweep()
    const checked = await reload(row.id)
    expect(checked).toMatchObject({
      apiStep: OutreachHandoffApiStep.checked,
      needsHumanAt: null,
      loadedCount: RECIPIENTS,
      loadSkips: NO_SKIPS,
    })
    expect(checked.previewSentAt).not.toBeNull()
    expect(await campaignRoutes(campaignId)).toEqual([
      'copy',
      'csv-upload',
      'preview-messages',
    ])
    expect(start).not.toHaveBeenCalled()
    expect(sendFull).not.toHaveBeenCalled()
    expect(slackMessage).toHaveBeenCalledTimes(1)
    const text = lastSlackText()
    expect(text).toContain('Text wave built and checked')
    expect(text).toContain(`Loaded: ${RECIPIENTS} of ${RECIPIENTS}`)
    expect(text).toContain('Send it from Scale to Win')
    expect(text).not.toContain('+1555555')

    await sweep()
    expect(slackMessage).toHaveBeenCalledTimes(1)
  })

  it('copies from S2W_SENDING_NUMBER when it is set', async () => {
    vi.stubEnv('S2W_SENDING_NUMBER', '+16175550148')
    const row = await wave()

    await sweep()

    const created = await reload(row.id)
    expect(created.sendingPhoneNumber).toBe('+16175550148')
    const copied = await campaigns.get(campaignIdOf(created))
    expect(copied.sendingPhoneNumber).toBe('+16175550148')
  })

  it('stops a zone with no template before copying anything', async () => {
    const row = await wave({ timeZone: 'US/Hawaii' })

    await sweep()

    const after = await stoppedWith(row.id, 'no_template_for_zone')
    expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
    expect(after.apiCampaignId).toBeNull()
    expect(
      await service.prisma.vendorMockRecord.count({
        where: { vendor: VendorMockVendor.scale_to_win },
      }),
    ).toBe(1)
  })

  it('stops on texting hours in the wrong zone before any upload', async () => {
    await records.seedScaleToWinTemplate(TEMPLATE_ID, {
      timezone: 'America/New_York',
      start: '09:00:00',
      end: '20:00:00',
    })
    const row = await wave()

    await sweep()
    await sweep()

    const after = await stoppedWith(row.id, 'hours_mismatch')
    expect(after.apiStep).toBe(OutreachHandoffApiStep.created)
    expect(await campaignRoutes(campaignIdOf(after))).toEqual(['copy'])
    expect(lastSlackText()).toContain('America/New_York')
  })

  it('stops on a script that is not the approved message', async () => {
    const row = await wave()
    await sweep()
    await service.prisma.outreach.update({
      where: { id: row.outreachId },
      data: { message: 'A different message' },
    })

    await sweep()

    const after = await stoppedWith(row.id, 'script_mismatch')
    expect(await campaignRoutes(campaignIdOf(after))).toEqual(['copy'])
  })

  it('stops on a Liquid tag other than first_name', async () => {
    const row = await wave({}, 'Hi {{ last_name }}, join my panel.')

    await sweep()
    await sweep()

    const after = await stoppedWith(row.id, 'script_unsupported_tag')
    expect(await campaignRoutes(campaignIdOf(after))).toEqual(['copy'])
  })

  it('stops on a failed load', async () => {
    const row = await toLoading()
    await setLoadJob(row, 'FAILED')

    await sweep()

    await stoppedWith(row.id, 'load_failed')
  })

  it('uploads again once after an interrupted load, then checks', async () => {
    const row = await toLoading()
    await setLoadJob(row, 'INTERRUPTED')

    await sweep()
    const retried = await reload(row.id)
    expect(retried.apiStep).toBe(OutreachHandoffApiStep.loading)
    expect(retried.needsHumanAt).toBeNull()
    expect(retried.loadSkips).toEqual({ reuploads: 1 })
    expect(await campaignRoutes(campaignIdOf(row))).toEqual([
      'copy',
      'csv-upload',
      'csv-upload',
    ])

    await sweep()
    const checked = await reload(row.id)
    expect(checked.apiStep).toBe(OutreachHandoffApiStep.checked)
    expect(checked.loadSkips).toEqual(NO_SKIPS)
  })

  it('stops on a second interrupted load', async () => {
    const row = await toLoading()
    await setLoadJob(row, 'INTERRUPTED')
    await sweep()
    await setLoadJob(row, 'INTERRUPTED')

    await sweep()

    await stoppedWith(row.id, 'load_interrupted')
  })

  it.each([
    ['count_over', RECIPIENTS + 1, 0],
    ['count_mismatch', RECIPIENTS - 2, 1],
    ['skips_over_ceiling', RECIPIENTS - 2, 2],
  ])(
    'stops a load whose counts fail with %s',
    async (reason, nContacts, nInvalid) => {
      const row = await toLoading()
      await records.setScaleToWinLoadResult(campaignIdOf(row), {
        ...NO_SKIPS,
        nContacts,
        nInvalid,
      })

      await sweep()

      const after = await stoppedWith(row.id, reason)
      expect(after.apiStep).toBe(OutreachHandoffApiStep.loading)
      expect(after.loadedCount).toBeNull()
      expect(slackMessage).toHaveBeenCalledTimes(1)
      expect(lastSlackText()).toContain(`Loaded ${nContacts} of ${RECIPIENTS}`)
    },
  )

  it('checks a wave when the key cannot send a preview', async () => {
    const row = await toLoading()
    vi.spyOn(campaigns, 'previewMessages').mockRejectedValue(
      new ScaleToWinApiError(
        'Scale to Win preview failed (403 FORBIDDEN)',
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
      ),
    )

    await sweep()

    const after = await reload(row.id)
    expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
    expect(after.needsHumanAt).toBeNull()
    expect(after.previewSentAt).toBeNull()
    expect(lastSlackText()).toContain('Preview: skipped')
  })

  it('checks a wave with no preview phone set, sending no preview', async () => {
    vi.stubEnv('S2W_PREVIEW_PHONE', '')
    const preview = vi.spyOn(campaigns, 'previewMessages')
    const row = await toLoading()

    await sweep()

    const after = await reload(row.id)
    expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
    expect(after.previewSentAt).toBeNull()
    expect(preview).not.toHaveBeenCalled()
    expect(lastSlackText()).toContain('Preview: skipped')
  })

  it('stops a wave whose outreach has no message', async () => {
    const row = await handoff({
      timeZone: 'US/Central',
      recipientCsvKey: 'test/1-1.csv',
      recipientCount: RECIPIENTS,
    })
    await managedWave(row.outreachId)

    await sweep()

    await stoppedWith(row.id, 'message_missing')
  })

  it('stops when Scale to Win reports errors sending the preview', async () => {
    const row = await toLoading()
    vi.spyOn(campaigns, 'previewMessages').mockResolvedValue({
      messages: [],
      errors: [
        {
          phoneNumber: '+15555550100',
          scriptVariantId: 'variant-1',
          error: 'Carrier rejected the message',
        },
      ],
    })

    await sweep()

    await stoppedWith(row.id, 'preview_failed')
  })

  it('stops a wave whose CSV is gone from S3', async () => {
    vi.spyOn(
      service.app.get(S3Service),
      'getFileStreamWithLength',
    ).mockResolvedValue(undefined)
    const row = await wave()

    await sweep()
    await sweep()

    const after = await stoppedWith(row.id, 'recipient_csv_missing')
    expect(after.apiStep).toBe(OutreachHandoffApiStep.created)
  })

  describe('watching the send', () => {
    // Runs the pending, created and loading steps, leaving the row checked.
    const toChecked = async () => {
      const loading = await toLoading()
      await sweep()
      const checked = await reload(loading.id)
      expect(checked.apiStep).toBe(OutreachHandoffApiStep.checked)
      return checked
    }

    const setStatus = (
      row: { apiCampaignId: string | null },
      status: ScaleToWinCampaignStatus,
    ) => records.setScaleToWinCampaignStatus(campaignIdOf(row), status)

    it('records a send a person started, dates the window and fires Wave Sent once', async () => {
      const start = vi.spyOn(campaigns, 'start')
      const sendFull = vi.spyOn(campaigns, 'sendFull')
      const row = await toChecked()
      const wave = await managedWave(row.outreachId)
      await setStatus(row, 'INITIAL_SEND_RUNNING')
      const before = new Date()

      await sweep()

      const sent = await reload(row.id)
      expect(sent.apiStep).toBe(OutreachHandoffApiStep.sent)
      expect(sent.needsHumanAt).toBeNull()
      if (!sent.sentAt) throw new Error('The row has no sentAt')
      expect(sent.sentAt >= before).toBe(true)
      const after = await service.prisma.managedPanelWave.findUniqueOrThrow({
        where: { id: wave.id },
      })
      expect(after.replyWindowEndsAt).toEqual(addHours(sent.sentAt, 48))
      expect(after.sentAt).toEqual(wave.sentAt)
      await vi.waitFor(() => expect(waveSentEvents()).toHaveLength(1))
      expect(waveSentEvents()[0]?.[2]).toMatchObject({
        organizationSlug: slug,
        wave: 2,
        handoff: 'api',
        loadedCount: RECIPIENTS,
        removedCount: 0,
      })

      await setStatus(row, 'INITIAL_SEND_COMPLETE')
      await sweep()
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(waveSentEvents()).toHaveLength(1)
      expect(await campaignRoutes(campaignIdOf(row))).toEqual([
        'copy',
        'csv-upload',
        'preview-messages',
      ])
      expect(start).not.toHaveBeenCalled()
      expect(sendFull).not.toHaveBeenCalled()
    })

    it('fires one Wave Sent from two concurrent runs', async () => {
      const row = await toChecked()
      await managedWave(row.outreachId)
      await setStatus(row, 'INITIAL_SEND_COMPLETE')

      await Promise.all([sweeper().sweep(), sweeper().sweep()])

      expect((await reload(row.id)).apiStep).toBe(OutreachHandoffApiStep.sent)
      await vi.waitFor(() => expect(waveSentEvents()).toHaveLength(1))
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(waveSentEvents()).toHaveLength(1)
    })

    it.each(['DRAFT', 'INITIAL_SEND_SCHEDULED'] as const)(
      'keeps watching a %s campaign',
      async (status) => {
        const row = await toChecked()
        await setStatus(row, status)

        await sweep()

        const after = await reload(row.id)
        expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
        expect(after.needsHumanAt).toBeNull()
        expect(after.sentAt).toBeNull()
      },
    )

    it.each(['ARCHIVED', 'INITIAL_SEND_CANCELING'] as const)(
      'stops a %s campaign as canceled',
      async (status) => {
        const row = await toChecked()
        await setStatus(row, status)

        await sweep()

        const after = await stoppedWith(row.id, 'campaign_canceled')
        expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
        expect(after.sentAt).toBeNull()
        expect(lastSlackText()).toContain('Reason: campaign_canceled')
      },
    )

    it('records a stopped wave a person sent by hand, writing nothing to Scale to Win', async () => {
      const row = await toLoading()
      await records.setScaleToWinLoadResult(campaignIdOf(row), {
        ...NO_SKIPS,
        nContacts: RECIPIENTS - 2,
        nInvalid: 1,
      })
      await sweep()
      const stopped = await stoppedWith(row.id, 'count_mismatch')
      const routes = await campaignRoutes(campaignIdOf(row))
      await managedWave(row.outreachId)
      await setStatus(row, 'INITIAL_SEND_RUNNING')

      await sweep()

      const after = await reload(row.id)
      expect(after.apiStep).toBe(OutreachHandoffApiStep.sent)
      expect(after.sentAt).not.toBeNull()
      expect(after.needsHumanAt).toEqual(stopped.needsHumanAt)
      expect(await campaignRoutes(campaignIdOf(row))).toEqual(routes)
      await vi.waitFor(() => expect(waveSentEvents()).toHaveLength(1))
      expect(waveSentEvents()[0]?.[2]).toMatchObject({
        handoff: 'api',
        loadedCount: null,
        removedCount: null,
      })
    })

    it('leaves a stopped wave to the person when its campaign is gone', async () => {
      const row = await handoff({
        apiStep: OutreachHandoffApiStep.checked,
        apiCampaignId: '5d0c1b2a-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
        needsHumanAt: new Date(),
        needsHumanReason: 'hours_mismatch',
      })

      const { deadLetters } = await service.jobs.runSchedule(
        's2wPanelWaveSweep',
        { allowDeadLetters: true },
      )

      expect(deadLetters).toEqual([])
      expect(await reload(row.id)).toEqual(row)
      expect(slackMessage).not.toHaveBeenCalled()
    })

    it('leaves a stopped wave alone while its campaign is unsent', async () => {
      const row = await toChecked()
      await sweeper().stop(row, 'hours_mismatch')

      await sweep()

      const after = await reload(row.id)
      expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
      expect(after.sentAt).toBeNull()
    })
  })

  describe('non-panel sends', () => {
    const SERVE_TEMPLATE_ID = '5a1f3c2e-8b7d-4e6a-9c0b-1d2e3f4a5b6c'

    beforeEach(async () => {
      await records.seedScaleToWinTemplate(SERVE_TEMPLATE_ID, {
        timezone: 'America/Chicago',
        start: '09:00:00',
        end: '20:00:00',
      })
      vi.spyOn(
        templatesConfig,
        'resolveServeTemplateCampaignId',
      ).mockImplementation((zone) =>
        zone === 'US/Central' ? SERVE_TEMPLATE_ID : null,
      )
    })

    const serve = async (
      outreach: Partial<Prisma.OutreachUncheckedUpdateInput> = {},
      data: Partial<Prisma.OutreachTextHandoffUncheckedCreateInput> = {},
    ) => {
      const row = await handoff({
        timeZone: 'US/Central',
        recipientCsvKey: 'test/1-1.csv',
        recipientCount: RECIPIENTS,
        ...data,
      })
      await service.prisma.outreach.update({
        where: { id: row.outreachId },
        data: { message: MESSAGE, ...outreach },
      })
      return row
    }

    const secondSend = (outreachId: number) =>
      service.prisma.outreachTextHandoff.create({
        data: {
          outreachId,
          sendSeq: 2,
          handler: OutreachHandoffHandler.api,
          apiStep: OutreachHandoffApiStep.pending,
          mode: 'shadow',
          sendAt: SEND_AT,
          timeZone: 'US/Central',
          recipientCsvKey: 'test/1-2.csv',
          recipientCount: RECIPIENTS,
        },
      })

    const toChecked = async (row: { id: string }) => {
      await sweep()
      await sweep()
      await sweep()
      const checked = await reload(row.id)
      expect(checked.apiStep).toBe(OutreachHandoffApiStep.checked)
      return checked
    }

    const begin = (row: { apiCampaignId: string | null }) =>
      records.setScaleToWinCampaignStatus(
        campaignIdOf(row),
        'INITIAL_SEND_RUNNING',
      )

    const outreachOf = (id: number) =>
      service.prisma.outreach.findUniqueOrThrow({ where: { id } })

    const undrawnFollowUp = async (roundOneId: number) => {
      const list = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: slug, sampleSize: 40 },
      })
      return service.prisma.outreach.create({
        data: {
          organizationSlug: slug,
          outreachType: OutreachType.text,
          status: OutreachStatus.pending,
          roundOneOutreachId: roundOneId,
          voterFileFilterId: list.id,
          scheduledLocalDate: format(addDays(new Date(), 60), 'yyyy-MM-dd'),
        },
      })
    }

    it.each([
      ['a text', {}, 'Text'],
      ['a poll', { outreachType: OutreachType.poll }, 'Poll'],
    ])('copies the Serve template for %s', async (_, outreach, label) => {
      const copy = vi.spyOn(campaigns, 'copy')
      const row = await serve(outreach)

      await sweep()

      const created = await reload(row.id)
      expect(created.apiStep).toBe(OutreachHandoffApiStep.created)
      expect(copy).toHaveBeenCalledTimes(1)
      expect(copy.mock.calls[0]?.[0]).toBe(SERVE_TEMPLATE_ID)
      const copied = await campaigns.get(campaignIdOf(created))
      expect(copied.name).toContain(`{Serve} ${label} #${row.outreachId}-1 - `)
      expect(copied.scriptVariants).toEqual([{ script: MESSAGE }])
    })

    it('copies the Serve template for a round 2', async () => {
      const copy = vi.spyOn(campaigns, 'copy')
      const roundOne = await serve()
      const row = await serve({ roundOneOutreachId: roundOne.outreachId })
      copy.mockClear()

      await sweep()

      const created = await reload(row.id)
      expect(copy.mock.calls.map(([id]) => id)).toEqual([
        SERVE_TEMPLATE_ID,
        SERVE_TEMPLATE_ID,
      ])
      expect((await campaigns.get(campaignIdOf(created))).name).toContain(
        `{Serve} Round 2 #${row.outreachId}-1 - `,
      )
    })

    it('copies the panel template for a confirmation, named as a Serve send', async () => {
      const copy = vi.spyOn(campaigns, 'copy')
      const waveRow = await wave()
      const row = await serve({
        managedPanelConfirmationForId: (await managedWave(waveRow.outreachId))
          .enrollmentId,
      })
      copy.mockClear()

      await sweep()

      const created = await reload(row.id)
      expect(copy.mock.calls.map(([id]) => id)).toEqual([
        TEMPLATE_ID,
        TEMPLATE_ID,
      ])
      expect((await campaigns.get(campaignIdOf(created))).name).toContain(
        `{Serve} Panel confirmation #${row.outreachId}-1 - `,
      )
    })

    it('leaves a panel wave on the panel template, name and CSV key', async () => {
      const copy = vi.spyOn(campaigns, 'copy')
      const row = await wave()
      const presign = vi.mocked(
        service.app.get(ScaleToWinContactsService).presignedPut,
      )

      await sweep()
      await sweep()

      expect(copy.mock.calls.map(([id]) => id)).toEqual([TEMPLATE_ID])
      const copied = await campaigns.get(campaignIdOf(await reload(row.id)))
      expect(copied.name).toContain(
        `{Serve-Civic Panel} Panel wave #${row.outreachId} - `,
      )
      expect(presign).toHaveBeenCalledWith(
        expect.objectContaining({ fileName: `outreach-${row.outreachId}.csv` }),
      )
    })

    it('names the campaign and CSV of each send of one outreach apart', async () => {
      const presign = vi.mocked(
        service.app.get(ScaleToWinContactsService).presignedPut,
      )
      const first = await serve({ outreachType: OutreachType.poll })
      const second = await secondSend(first.outreachId)

      await sweep()
      await sweep()

      const names = await Promise.all(
        [first, second].map(
          async (row) =>
            (await campaigns.get(campaignIdOf(await reload(row.id)))).name,
        ),
      )
      expect(names[0]).toContain(`{Serve} Poll #${first.outreachId}-1 - `)
      expect(names[1]).toContain(`{Serve} Poll #${first.outreachId}-2 - `)
      expect(presign.mock.calls.map(([input]) => input.fileName)).toEqual([
        `outreach-${first.outreachId}-1.csv`,
        `outreach-${first.outreachId}-2.csv`,
      ])
    })

    it('stops a send whose zone has no Serve template, not a wave', async () => {
      vi.spyOn(
        templatesConfig,
        'resolveServeTemplateCampaignId',
      ).mockReturnValue(null)
      const copy = vi.spyOn(campaigns, 'copy')
      const text = await serve()
      const panel = await wave()

      await sweep()

      const stopped = await stoppedWith(text.id, 'no_template_for_zone')
      expect(stopped.apiStep).toBe(OutreachHandoffApiStep.pending)
      expect(stopped.apiCampaignId).toBeNull()
      expect((await reload(panel.id)).apiStep).toBe(
        OutreachHandoffApiStep.created,
      )
      expect(copy).toHaveBeenCalledTimes(1)
    })

    it('stops a send when Scale to Win rejects the copy', async () => {
      vi.spyOn(campaigns, 'copy').mockRejectedValue(
        new ScaleToWinApiError(
          'Scale to Win copy failed (400 VALIDATION_ERROR)',
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
        ),
      )
      const row = await serve()

      await sweep()

      const after = await stoppedWith(row.id, 'pending_VALIDATION_ERROR')
      expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
      expect(after.apiCampaignId).toBeNull()
    })

    describe('the send image', () => {
      const IMAGE_URL = `https://${ASSET_DOMAIN}/serve-text/office/image.png`
      const MMS_MEDIA = 'MMS_MEDIA'

      const withImage = (imageUrl: string | null = IMAGE_URL) =>
        serve({ imageUrl })

      const mediaPresigns = () =>
        vi
          .mocked(service.app.get(ScaleToWinContactsService).presignedPut)
          .mock.calls.map(([input]) => input)
          .filter(({ type }) => type === MMS_MEDIA)

      const imageReads = () =>
        vi
          .mocked(service.app.get(S3Service).getFileStreamWithLength)
          .mock.calls.filter(([bucket]) => bucket === ASSET_DOMAIN)

      it('uploads the image as MMS media and copies with its token', async () => {
        const putMedia = vi.spyOn(
          service.app.get(ScaleToWinContactsService),
          'putMedia',
        )
        const copy = vi.spyOn(campaigns, 'copy')
        const row = await withImage()

        await sweep()

        const created = await reload(row.id)
        expect(created.apiStep).toBe(OutreachHandoffApiStep.created)
        expect(mediaPresigns()).toEqual([
          {
            type: MMS_MEDIA,
            contentType: 'image/png',
            fileName: `outreach-${row.outreachId}-1.png`,
          },
        ])
        expect(imageReads().map(([, key]) => key)).toEqual([
          'serve-text/office/image.png',
        ])
        expect(putMedia).toHaveBeenCalledWith(
          expect.objectContaining({
            contentType: 'image/png',
            contentLength: 2048,
          }),
        )
        const token = copy.mock.calls[0]?.[1].mediaUploadToken
        expect(token).toEqual(expect.any(String))
        const copied = await campaigns.get(campaignIdOf(created))
        expect(copied.scriptVariants[0]?.mediaUrl).toContain(String(token))

        await sweep()
        await sweep()
        expect((await reload(row.id)).apiStep).toBe(
          OutreachHandoffApiStep.checked,
        )
        expect(await campaignRoutes(campaignIdOf(created))).toEqual([
          'copy',
          'csv-upload',
          'preview-messages',
        ])
      })

      it('uploads the image of a poll the same way', async () => {
        const row = await serve({
          outreachType: OutreachType.poll,
          imageUrl: IMAGE_URL,
        })

        await sweep()

        expect((await reload(row.id)).apiStep).toBe(
          OutreachHandoffApiStep.created,
        )
        expect(mediaPresigns()).toHaveLength(1)
      })

      it('makes no media call for a send without an image', async () => {
        const copy = vi.spyOn(campaigns, 'copy')
        const row = await withImage(null)

        await sweep()
        await sweep()

        const loading = await reload(row.id)
        expect(loading.apiStep).toBe(OutreachHandoffApiStep.loading)
        expect(mediaPresigns()).toEqual([])
        expect(imageReads()).toEqual([])
        expect(copy.mock.calls[0]?.[1].mediaUploadToken).toBeUndefined()
        expect(
          (await campaigns.get(campaignIdOf(loading))).scriptVariants[0]
            ?.mediaUrl,
        ).toBeUndefined()
      })

      it('stops media_failed when the image PUT is refused, copying nothing', async () => {
        const copy = vi.spyOn(campaigns, 'copy')
        vi.spyOn(
          service.app.get(ScaleToWinHttpService),
          'putPresigned',
        ).mockRejectedValue(
          new ScaleToWinApiError(
            'Scale to Win PUT presigned upload failed (403)',
            HttpStatus.FORBIDDEN,
            undefined,
          ),
        )
        const row = await withImage()

        await sweep()

        const after = await stoppedWith(row.id, 'media_failed')
        expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
        expect(after.apiCampaignId).toBeNull()
        expect(copy).not.toHaveBeenCalled()
        expect(slackMessage).toHaveBeenCalledTimes(1)
        const text = lastSlackText()
        expect(text).toContain('Reason: media_failed')
        expect(text).toContain('Cause: upload:')
        expect(text).toContain('Step: pending')
        const presigned = await vi.mocked(
          service.app.get(ScaleToWinContactsService).presignedPut,
        ).mock.results[0]?.value
        expect(text).not.toContain(presigned.token)
        expect(text).not.toContain(new URL(presigned.signedPutUrl).pathname)
      })

      it('stops media_failed on a refused presign, not retrying it', async () => {
        const copy = vi.spyOn(campaigns, 'copy')
        vi.mocked(service.app.get(ScaleToWinContactsService).presignedPut)
          .mockReset()
          .mockRejectedValue(
            new ScaleToWinApiError(
              'Scale to Win /uploads/presigned-put failed (400 BAD_REQUEST)',
              HttpStatus.BAD_REQUEST,
              'BAD_REQUEST',
            ),
          )
        const row = await withImage()

        await sweep()

        await stoppedWith(row.id, 'media_failed')
        expect(lastSlackText()).toContain('Cause: presign:')
        expect(copy).not.toHaveBeenCalled()
      })

      it.each([
        ['a 429', HttpStatus.TOO_MANY_REQUESTS],
        ['a 503', HttpStatus.SERVICE_UNAVAILABLE],
        ['a timeout', undefined],
      ])(
        'fails the run on %s from the presign, leaving the row pending',
        async (_, status) => {
          const copy = vi.spyOn(campaigns, 'copy')
          const presign = vi.mocked(
            service.app.get(ScaleToWinContactsService).presignedPut,
          )
          presign.mockRejectedValue(
            new ScaleToWinApiError(
              'Scale to Win presign failed',
              status,
              undefined,
            ),
          )
          const row = await withImage()

          const { deadLetters } = await service.jobs.runSchedule(
            's2wPanelWaveSweep',
            { allowDeadLetters: true },
          )

          expect(deadLetters).toHaveLength(1)
          const after = await reload(row.id)
          expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
          expect(after.needsHumanAt).toBeNull()
          expect(copy).not.toHaveBeenCalled()
          expect(slackMessage).not.toHaveBeenCalled()

          presign.mockImplementation(presignThroughMock)
          await sweeper().sweep()

          expect((await reload(row.id)).apiStep).toBe(
            OutreachHandoffApiStep.created,
          )
        },
      )

      it('uploads again on a retry rather than reuse a token', async () => {
        const copy = vi.spyOn(campaigns, 'copy')
        copy.mockRejectedValue(
          new ScaleToWinApiError(
            'Scale to Win copy failed (503)',
            HttpStatus.SERVICE_UNAVAILABLE,
            undefined,
          ),
        )
        const row = await withImage()

        const { deadLetters } = await service.jobs.runSchedule(
          's2wPanelWaveSweep',
          { allowDeadLetters: true },
        )
        expect(deadLetters).toHaveLength(1)
        expect((await reload(row.id)).apiStep).toBe(
          OutreachHandoffApiStep.pending,
        )
        const failedTokens = copy.mock.calls.map(
          ([, input]) => input.mediaUploadToken,
        )
        expect(new Set(failedTokens).size).toBe(failedTokens.length)

        copy.mockRestore()
        const retried = vi.spyOn(campaigns, 'copy')
        await sweeper().sweep()

        expect((await reload(row.id)).apiStep).toBe(
          OutreachHandoffApiStep.created,
        )
        expect(mediaPresigns()).toHaveLength(failedTokens.length + 1)
        expect(failedTokens).not.toContain(
          retried.mock.calls[0]?.[1].mediaUploadToken,
        )
      })

      it.each([
        ['a throttle', new ServiceUnavailableException('AWS is limiting')],
        ['a server fault', new BadGatewayException('AWS failed')],
        ['a dropped connection', new Error('socket hang up')],
      ])('fails the run on %s from our own storage', async (_, failure) => {
        vi.mocked(
          service.app.get(S3Service).getFileStreamWithLength,
        ).mockRejectedValue(failure)
        const row = await withImage()

        const { deadLetters } = await service.jobs.runSchedule(
          's2wPanelWaveSweep',
          { allowDeadLetters: true },
        )

        expect(deadLetters).toHaveLength(1)
        const after = await reload(row.id)
        expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
        expect(after.needsHumanAt).toBeNull()
        expect(mediaPresigns()).toEqual([])
      })

      it('stops media_failed when our own storage refuses the read', async () => {
        vi.mocked(
          service.app.get(S3Service).getFileStreamWithLength,
        ).mockRejectedValue(new ForbiddenException('Access denied'))
        const row = await withImage()

        await sweep()

        await stoppedWith(row.id, 'media_failed')
        expect(lastSlackText()).toContain('Cause: fetch:')
        expect(mediaPresigns()).toEqual([])
      })

      it('stops media_failed when the image is gone from storage', async () => {
        vi.mocked(
          service.app.get(S3Service).getFileStreamWithLength,
        ).mockResolvedValue(undefined)
        const row = await withImage()

        await sweep()

        await stoppedWith(row.id, 'media_failed')
        expect(lastSlackText()).toContain('Cause: fetch:')
        expect(mediaPresigns()).toEqual([])
      })

      it('stops media_failed on an image that is not on the asset domain', async () => {
        const row = await withImage('https://elsewhere.example/header.png')

        await sweep()

        await stoppedWith(row.id, 'media_failed')
        expect(imageReads()).toEqual([])
        expect(mediaPresigns()).toEqual([])
      })

      it.each([
        [
          'over the 5 MB cap',
          { contentType: 'image/png', contentLength: 5 * 1024 * 1024 + 1 },
        ],
        [
          'of an unsupported type',
          { contentType: 'image/webp', contentLength: 2048 },
        ],
        ['of an unknown type', { contentType: '', contentLength: 2048 }],
      ])(
        'stops media_failed on an image %s, never calling Scale to Win',
        async (_, found) => {
          image = found
          const copy = vi.spyOn(campaigns, 'copy')
          const row = await withImage()

          await sweep()

          const after = await stoppedWith(row.id, 'media_failed')
          expect(after.apiStep).toBe(OutreachHandoffApiStep.pending)
          expect(mediaPresigns()).toEqual([])
          expect(copy).not.toHaveBeenCalled()
          expect(
            await service.prisma.vendorMockRecord.count({
              where: { vendor: VendorMockVendor.scale_to_win },
            }),
          ).toBe(2)
          expect(slackMessage).toHaveBeenCalledTimes(1)
        },
      )

      it('takes an image of exactly the cap', async () => {
        image = { contentType: 'image/jpeg', contentLength: 5 * 1024 * 1024 }
        const row = await withImage()

        await sweep()

        expect((await reload(row.id)).apiStep).toBe(
          OutreachHandoffApiStep.created,
        )
        expect(mediaPresigns()).toEqual([
          expect.objectContaining({
            contentType: 'image/jpeg',
            fileName: `outreach-${row.outreachId}-1.jpg`,
          }),
        ])
      })

      it('names the media of each send of one outreach apart', async () => {
        const first = await serve({
          outreachType: OutreachType.poll,
          imageUrl: IMAGE_URL,
        })
        await secondSend(first.outreachId)

        await sweep()
        await sweep()

        expect(mediaPresigns().map(({ fileName }) => fileName)).toEqual([
          `outreach-${first.outreachId}-1.png`,
          `outreach-${first.outreachId}-2.png`,
        ])
      })

      it('stops media_missing before the CSV when the copy kept no image', async () => {
        const row = await withImage()
        await sweep()
        const created = await reload(row.id)
        await records.patchState(
          VendorMockVendor.scale_to_win,
          'campaign',
          campaignIdOf(created),
          { scriptVariants: [{ script: MESSAGE }] },
        )

        await sweep()

        const after = await stoppedWith(row.id, 'media_missing')
        expect(after.apiStep).toBe(OutreachHandoffApiStep.created)
        expect(await campaignRoutes(campaignIdOf(created))).toEqual(['copy'])
        expect(slackMessage).toHaveBeenCalledTimes(1)
        expect(lastSlackText()).toContain('Reason: media_missing')
        expect(lastSlackText()).toContain('/admin/')
      })
    })

    it('records the day a text went out and moves its follow-up', async () => {
      const openWindow = vi.spyOn(
        service.app.get(OutreachPanelRepliesService),
        'openAgentReplyWindow',
      )
      const row = await serve()
      const followUp = await undrawnFollowUp(row.outreachId)
      const checked = await toChecked(row)
      await begin(checked)

      await sweep()

      const sent = await reload(row.id)
      expect(sent.apiStep).toBe(OutreachHandoffApiStep.sent)
      if (!sent.sentAt) throw new Error('The row has no sentAt')
      const sentOn = formatInTimeZone(sent.sentAt, 'US/Central', 'yyyy-MM-dd')
      expect((await outreachOf(row.outreachId)).sentOn).toBe(sentOn)
      const expected = format(
        max([
          addBusinessDays(parseISO(sentOn), FOLLOW_UP_BUSINESS_DAYS),
          addBusinessDays(parseISO(roundTwoDrawCutoff(new Date())), 1),
        ]),
        'yyyy-MM-dd',
      )
      expect(await outreachOf(followUp.id)).toMatchObject({
        scheduledLocalDate: expected,
        sendDateCorrectedBy: 'scale to win sweep',
        sendDateCorrectedFrom: followUp.scheduledLocalDate,
      })
      expect(
        await service.app.get(OutreachSendDateService).readFor(row.outreachId),
      ).toMatchObject({ sentOn, senderRecorded: true })
      expect(openWindow).not.toHaveBeenCalled()
      expect(waveSentEvents()).toHaveLength(0)
    })

    it('keeps a day already recorded and a send recorded twice', async () => {
      const row = await serve()
      await service.prisma.outreach.update({
        where: { id: row.outreachId },
        data: { sentOn: '2026-11-30' },
      })
      const followUp = await undrawnFollowUp(row.outreachId)
      const checked = await toChecked(row)
      await begin(checked)

      await sweep()
      await sweep()

      expect((await reload(row.id)).apiStep).toBe(OutreachHandoffApiStep.sent)
      expect((await outreachOf(row.outreachId)).sentOn).toBe('2026-11-30')
      expect((await outreachOf(followUp.id)).scheduledLocalDate).toBe(
        followUp.scheduledLocalDate,
      )
    })

    it('does not date the outreach by a poll expansion going out', async () => {
      const first = await serve({ outreachType: OutreachType.poll })
      const second = await secondSend(first.outreachId)
      await sweep()
      await sweep()
      await sweep()
      await begin(await reload(second.id))

      await sweep()

      expect((await reload(second.id)).apiStep).toBe(
        OutreachHandoffApiStep.sent,
      )
      expect((await outreachOf(first.outreachId)).sentOn).toBeNull()
    })

    it('leaves the row unsent when recording the day fails', async () => {
      const row = await serve()
      const checked = await toChecked(row)
      await begin(checked)
      vi.spyOn(
        service.app.get(OutreachSendDateService),
        'recordFromSender',
      ).mockRejectedValue(new Error('database went away'))

      await sweep()

      const after = await stoppedWith(row.id, 'checked_error')
      expect(after.apiStep).toBe(OutreachHandoffApiStep.checked)
      expect(after.sentAt).toBeNull()
      expect((await outreachOf(row.outreachId)).sentOn).toBeNull()
    })
  })
})
