import { HttpStatus } from '@nestjs/common'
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
  disableVendorCrons,
  useAppEnvOverrides,
} from '@/shared/test-utils/appEnvOverrides'
import { useTestService } from '@/test-service'
import { VendorMockRecordService } from '@/vendorMocks/vendorMockRecord.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import * as templatesConfig from '@/vendors/scaleToWin/config/templates.config'
import { ScaleToWinBaseConfig } from '@/vendors/scaleToWin/config/scaleToWinBaseConfig'
import { ScaleToWinCampaignService } from '@/vendors/scaleToWin/services/scaleToWinCampaign.service'
import { ScaleToWinContactsService } from '@/vendors/scaleToWin/services/scaleToWinContacts.service'
import { ScaleToWinApiError } from '@/vendors/scaleToWin/services/scaleToWinHttp.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { SlackService } from '@/vendors/slack/services/slack.service'
import * as handoffMetrics from '../observability/managedPanelHandoff.metrics'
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

  beforeEach(async () => {
    vi.stubEnv('OUTREACH_TEXT_CSVS_BUCKET', 'outreach-text-csvs-test')
    vi.stubEnv('S2W_PREVIEW_PHONE', '+15555550199')
    records = service.app.get(VendorMockRecordService)
    campaigns = service.app.get(ScaleToWinCampaignService)
    // The real client, pointed at the test app's own Scale to Win mock: the
    // test app listens on a random port while vendorBaseUrl points at
    // localhost:3000, so the origin is the one thing substituted.
    const origin = String(service.client.defaults.baseURL)
    vi.spyOn(ScaleToWinBaseConfig.prototype, 'baseUrl', 'get').mockReturnValue(
      `${origin}/v1/vendor-mocks/scaleToWin`,
    )
    const contacts = service.app.get(ScaleToWinContactsService)
    const presignedPut = contacts.presignedPut.bind(contacts)
    vi.spyOn(contacts, 'presignedPut').mockImplementation(async (fileName) => {
      const presigned = await presignedPut(fileName)
      const { pathname } = new URL(presigned.signedPutUrl)
      return { ...presigned, signedPutUrl: `${origin}${pathname}` }
    })
    await records.seedScaleToWinTemplate(TEMPLATE_ID, {
      timezone: 'America/Chicago',
      start: '09:00:00',
      end: '20:00:00',
    })
    vi.spyOn(templatesConfig, 'resolveTemplateCampaignId').mockImplementation(
      (zone) => (zone === 'US/Central' ? TEMPLATE_ID : null),
    )
    vi.spyOn(
      service.app.get(S3Service),
      'getFileStreamWithLength',
    ).mockImplementation(() =>
      Promise.resolve({
        body: Readable.from([CSV]),
        contentLength: Buffer.byteLength(CSV),
      }),
    )
  })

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
})
