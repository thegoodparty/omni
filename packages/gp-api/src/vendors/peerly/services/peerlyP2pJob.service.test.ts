import { BadGatewayException, BadRequestException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { AxiosError, AxiosHeaders } from 'axios'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { PinoLogger } from 'nestjs-pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { P2P_SCRIPT_MAX_LENGTH } from '@goodparty_org/contracts'
import {
  P2P_JOB_DEFAULTS,
  P2P_JOB_READ_TIMEOUT_MS,
  P2P_REPLY_SCHEDULE_ID,
} from '../constants/p2pJob.constants'
import {
  CreateJobResponseDto,
  GetJobResponseDto,
  JobDetailedStatsResponseDto,
} from '../schemas/peerlyP2pSms.schema'
import { CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS } from '../schemas/fixtures/createJobResponseWithAgents.fixture'
import { PeerlyJob, PeerlyJobStatus } from '../peerly.types'
import { PeerlyMediaService } from './peerlyMedia.service'
import { PeerlyP2pJobService } from './peerlyP2pJob.service'
import { PeerlyScheduleService } from './peerlySchedule.service'
import { PeerlyErrorHandlingService } from './peerlyErrorHandling.service'
import { PeerlyHttpService } from './peerlyHttp.service'

describe('PeerlyP2pJobService', () => {
  let service: PeerlyP2pJobService
  let mockMediaService: { createMedia: ReturnType<typeof vi.fn> }
  let mockScheduleService: { createSchedule: ReturnType<typeof vi.fn> }
  let mockHttpService: {
    post: ReturnType<typeof vi.fn>
    get: ReturnType<typeof vi.fn>
    put: ReturnType<typeof vi.fn>
    delete: ReturnType<typeof vi.fn>
    validateResponse: ReturnType<typeof vi.fn>
    getAuthenticatedUser: ReturnType<typeof vi.fn>
  }
  let mockErrorHandling: {
    handleApiError: ReturnType<typeof vi.fn>
  }

  const baseJobParams = {
    campaignId: 1,
    listId: 100,
    imageInfo: {
      fileStream: Buffer.from('fake-image'),
      fileName: 'image.png',
      mimeType: 'image/png',
      title: 'Test Image',
    },
    scriptText: 'Hello {first_name}',
    identityId: 'identity-123',
    name: 'test-campaign - 02/01/2025',
  }

  beforeEach(async () => {
    mockMediaService = {
      createMedia: vi.fn().mockResolvedValue('media-456'),
    }
    mockScheduleService = {
      createSchedule: vi.fn().mockResolvedValue(99999),
    }
    mockHttpService = {
      post: vi.fn(),
      get: vi.fn(),
      put: vi.fn().mockResolvedValue({ data: {} }),
      delete: vi.fn(),
      validateResponse: vi
        .fn()
        .mockImplementation((_data, _dto, _ctx) => _data),
      getAuthenticatedUser: vi.fn().mockResolvedValue({
        user_id: 1,
        first_name: 'jane',
        last_name: 'doe',
        email: 'api@goodparty.org',
        user_type: 'api',
        identities: [],
        local_timezone: 'America/New_York',
      }),
    }
    mockErrorHandling = {
      handleApiError: vi.fn().mockImplementation(() => {
        throw new BadGatewayException('mock error')
      }),
    }

    mockHttpService.post.mockImplementation((path: string) => {
      if (
        path.includes('/1to1/jobs') &&
        !path.includes('assignlist') &&
        !path.includes('request_canvassers')
      ) {
        return Promise.resolve({ data: { id: 'job-789' }, headers: {} })
      }
      return Promise.resolve({ data: {} })
    })
    mockHttpService.get.mockResolvedValue({ data: [] })

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeerlyP2pJobService,
        { provide: PinoLogger, useValue: createMockLogger() },
        { provide: PeerlyMediaService, useValue: mockMediaService },
        { provide: PeerlyScheduleService, useValue: mockScheduleService },
        { provide: PeerlyHttpService, useValue: mockHttpService },
        {
          provide: PeerlyErrorHandlingService,
          useValue: mockErrorHandling,
        },
      ],
    }).compile()

    service = module.get(PeerlyP2pJobService)
    Object.defineProperty(service, 'logger', {
      get: () => createMockLogger(),
      configurable: true,
    })
  })

  describe('createPeerlyP2pJob', () => {
    it('passes didState and didNpaSubset through to the job creation POST', async () => {
      const jobId = await service.createPeerlyP2pJob({
        ...baseJobParams,
        didState: 'CA',
        didNpaSubset: ['619', '858'],
      })

      expect(jobId).toBe('job-789')
      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1]).toEqual(
        expect.objectContaining({
          did_state: 'CA',
          did_npa_subset: ['619', '858'],
        }),
      )
    })

    it('defaults didState to P2P_JOB_DEFAULTS.DID_STATE when not provided', async () => {
      await service.createPeerlyP2pJob(baseJobParams)

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1]).toEqual(
        expect.objectContaining({
          did_state: P2P_JOB_DEFAULTS.DID_STATE,
        }),
      )
    })

    it('assigns the given agents to the job', async () => {
      await service.createPeerlyP2pJob({
        ...baseJobParams,
        agentIds: ['agent-1@11537225'],
      })

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall![1]).toEqual(
        expect.objectContaining({ agent_ids: ['agent-1@11537225'] }),
      )
    })

    it('returns the job id from a reply whose assigned agents are objects', async () => {
      mockHttpService.validateResponse.mockImplementation((data: unknown) =>
        CreateJobResponseDto.create(data),
      )
      mockHttpService.post.mockImplementation((path: string) =>
        Promise.resolve(
          path === '/1to1/jobs'
            ? { data: CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS, headers: {} }
            : { data: {} },
        ),
      )

      await expect(
        service.createPeerlyP2pJob({
          ...baseJobParams,
          agentIds: ['7nY5T2voUcPm0v8bAi8ORV06XPT2@11537225'],
        }),
      ).resolves.toBe(CREATE_JOB_RESPONSE_WITH_POPULATED_AGENTS.id)
    })

    it('sends no agent_ids when there is no agent', async () => {
      await service.createPeerlyP2pJob(baseJobParams)

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall![1]).not.toHaveProperty('agent_ids')
    })

    it('defaults didNpaSubset to empty array when not provided', async () => {
      await service.createPeerlyP2pJob(baseJobParams)

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1]).not.toHaveProperty('did_npa_subset')
    })

    it('calls media, createSchedule, createJob, assignList in order', async () => {
      const callOrder: string[] = []
      mockMediaService.createMedia.mockImplementation(async () => {
        callOrder.push('createMedia')
        return 'media-456'
      })
      mockScheduleService.createSchedule.mockImplementation(async () => {
        callOrder.push('createSchedule')
        return 99999
      })
      mockHttpService.post.mockImplementation(async (path: string) => {
        if (
          path.includes('/1to1/jobs') &&
          !path.includes('assignlist') &&
          !path.includes('request_canvassers')
        ) {
          callOrder.push('createJob')
          return { data: { id: 'job-789' }, headers: {} }
        }
        if (path.includes('assignlist')) {
          callOrder.push('assignListToJob')
          return { data: {} }
        }
        return { data: {} }
      })

      await service.createPeerlyP2pJob({
        ...baseJobParams,
        didState: 'NY',
        didNpaSubset: ['212'],
      })

      expect(callOrder).toEqual([
        'createMedia',
        'createSchedule',
        'createJob',
        'assignListToJob',
      ])
    })

    it('uses dynamic schedule_id from createSchedule in job creation', async () => {
      mockScheduleService.createSchedule.mockResolvedValue(77777)

      await service.createPeerlyP2pJob(baseJobParams)

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1]).toEqual(
        expect.objectContaining({ schedule_id: 77777 }),
      )
    })

    it('fails job creation when createSchedule rejects', async () => {
      mockScheduleService.createSchedule.mockRejectedValue(
        new BadGatewayException('Schedule API down'),
      )

      await expect(service.createPeerlyP2pJob(baseJobParams)).rejects.toThrow(
        BadGatewayException,
      )

      expect(mockMediaService.createMedia).toHaveBeenCalled()
      expect(
        mockHttpService.post.mock.calls.some((c) => c[0] === '/1to1/jobs'),
      ).toBe(false)
    })

    it('passes media ID from createMedia to createJob templates', async () => {
      mockMediaService.createMedia.mockResolvedValue('media-custom-id')

      await service.createPeerlyP2pJob(baseJobParams)

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1].templates[0].media.media_id).toBe(
        'media-custom-id',
      )
    })

    it('extracts date-only from ISO scheduledDate', async () => {
      await service.createPeerlyP2pJob({
        ...baseJobParams,
        scheduledDate: '2025-03-15T14:30:00.000Z',
      })

      const jobPostCall = mockHttpService.post.mock.calls.find(
        (c) => c[0] === '/1to1/jobs',
      )
      expect(jobPostCall).toBeDefined()
      expect(jobPostCall![1]).toEqual(
        expect.objectContaining({
          start_date: '2025-03-15',
          end_date: '2025-03-28',
        }),
      )
    })

    it('mints the schedule at the chosen start and stamps the window in its name', async () => {
      await service.createPeerlyP2pJob({
        ...baseJobParams,
        scheduledDate: '2026-09-26T10:00:00-05:00',
        scheduledStartTime: '10:00',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(' - 2026-09-26 10:00 US/Eastern - '),
        '10:00',
        'US/Eastern',
      )
    })

    it("mints the schedule in the candidate state's zone", async () => {
      await service.createPeerlyP2pJob({
        ...baseJobParams,
        didState: 'CA',
        scheduledDate: '2026-09-26T10:00:00-07:00',
        scheduledStartTime: '10:00',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(' - 2026-09-26 10:00 US/Pacific - '),
        '10:00',
        'US/Pacific',
      )
    })

    it('opens the schedule at 9am when no start time is stored', async () => {
      await service.createPeerlyP2pJob({
        ...baseJobParams,
        scheduledDate: '2025-03-15T14:30:00.000Z',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(' - 2025-03-15 09:00 US/Eastern - '),
        '09:00',
        'US/Eastern',
      )
    })

    it('rejects script text over the MMS limit before any Peerly calls', async () => {
      await expect(
        service.createPeerlyP2pJob({
          ...baseJobParams,
          scriptText: 'x'.repeat(P2P_SCRIPT_MAX_LENGTH + 1),
        }),
      ).rejects.toThrow(BadRequestException)

      expect(mockMediaService.createMedia).not.toHaveBeenCalled()
      expect(mockScheduleService.createSchedule).not.toHaveBeenCalled()
      expect(mockHttpService.post).not.toHaveBeenCalled()
    })

    it('throws BadGatewayException when media creation fails', async () => {
      mockMediaService.createMedia.mockRejectedValue(
        new Error('Media upload failed'),
      )

      await expect(service.createPeerlyP2pJob(baseJobParams)).rejects.toThrow(
        BadGatewayException,
      )

      expect(mockHttpService.post).not.toHaveBeenCalled()
    })

    it('throws BadGatewayException when job creation fails (media already created)', async () => {
      mockHttpService.post.mockRejectedValue(new Error('Job creation failed'))

      await expect(service.createPeerlyP2pJob(baseJobParams)).rejects.toThrow(
        BadGatewayException,
      )

      expect(mockMediaService.createMedia).toHaveBeenCalled()
      expect(
        mockHttpService.post.mock.calls.some(
          (c) => typeof c[0] === 'string' && c[0].includes('assignlist'),
        ),
      ).toBe(false)
    })

    it('propagates a BadRequestException content rejection instead of the generic 502', async () => {
      const rejectionMessage =
        'Message cannot contain tinyurl.com links. Please correct your message.'
      mockHttpService.post.mockImplementation((path: string) =>
        path === '/1to1/jobs'
          ? Promise.reject(new Error('Request failed with status code 400'))
          : Promise.resolve({ data: {} }),
      )
      mockErrorHandling.handleApiError.mockImplementation(() => {
        throw new BadRequestException(rejectionMessage)
      })

      const promise = service.createPeerlyP2pJob(baseJobParams)
      await expect(promise).rejects.toThrow(BadRequestException)
      await expect(promise).rejects.toThrow(rejectionMessage)
    })

    it('throws BadGatewayException when list assignment fails (job already created)', async () => {
      mockHttpService.post.mockImplementation((path: string) => {
        if (path.includes('assignlist')) {
          return Promise.reject(new Error('List assignment failed'))
        }
        if (
          path.includes('/1to1/jobs') &&
          !path.includes('request_canvassers')
        ) {
          return Promise.resolve({ data: { id: 'job-789' }, headers: {} })
        }
        return Promise.resolve({ data: {} })
      })

      await expect(service.createPeerlyP2pJob(baseJobParams)).rejects.toThrow(
        BadGatewayException,
      )

      expect(
        mockHttpService.post.mock.calls.some((c) => c[0] === '/1to1/jobs'),
      ).toBe(true)
      expect(
        mockHttpService.post.mock.calls.some(
          (c) =>
            typeof c[0] === 'string' && c[0].includes('request_canvassers'),
        ),
      ).toBe(false)
    })
  })

  describe('updatePeerlyP2pJob', () => {
    it('keeps the 14-day reply window when the send date moves across a DST change', async () => {
      mockMediaService.createMedia.mockResolvedValueOnce('media-1')

      await service.updatePeerlyP2pJob({
        jobId: 'job-1',
        campaignId: 1,
        imageInfo: baseJobParams.imageInfo,
        scriptText: 'Hello {first_name}',
        identityId: 'identity-123',
        rescheduleDate: '2026-10-25',
        rescheduleStartTime: '18:00',
      })

      expect(mockHttpService.put).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.objectContaining({
          schedule_id: 99999,
          start_date: '2026-10-25',
          end_date: '2026-11-07',
        }),
      )
    })
  })

  describe('deleteJob', () => {
    it('deletes the job through the HTTP service', async () => {
      mockHttpService.delete.mockResolvedValue(undefined)

      await service.deleteJob('job-1')

      expect(mockHttpService.delete).toHaveBeenCalledWith('/1to1/jobs/job-1')
    })

    // Cancel retries after a refund failure re-run the delete; the job being
    // gone already is the desired state, not a vendor failure.
    it('treats an already-deleted job (404) as success', async () => {
      mockHttpService.delete.mockRejectedValue(
        Object.assign(new Error('Request failed with status code 404'), {
          isAxiosError: true,
          response: { status: 404 },
        }),
      )

      await expect(service.deleteJob('job-1')).resolves.toBeUndefined()
    })

    it('throws BadGatewayException on any other vendor failure', async () => {
      mockHttpService.delete.mockRejectedValue(new Error('boom'))

      await expect(service.deleteJob('job-1')).rejects.toThrow(
        BadGatewayException,
      )
    })
  })

  describe('findJob', () => {
    const vendorError = (status: number) =>
      Object.assign(new Error(`Request failed with status code ${status}`), {
        isAxiosError: true,
        response: { status },
      })

    it('returns the job when Peerly has it', async () => {
      const mockJob = {
        id: 'job-1',
        status: PeerlyJobStatus.ACTIVE,
        leads_remaining: 42,
      }
      mockHttpService.get.mockResolvedValue({ data: mockJob })

      await expect(service.findJob('job-1')).resolves.toEqual(mockJob)
    })

    // Peerly's docs list only 200 and 400 for this read; a staff-typed id
    // that names no job is an answer, not an outage.
    it.each([400, 404])('returns null on a %i', async (status) => {
      mockHttpService.get.mockRejectedValue(vendorError(status))

      await expect(service.findJob('nope')).resolves.toBeNull()
    })

    it('throws BadGatewayException on any other vendor failure', async () => {
      mockHttpService.get.mockRejectedValue(vendorError(500))

      await expect(service.findJob('job-1')).rejects.toThrow(
        BadGatewayException,
      )
    })
  })

  describe('getJob', () => {
    it('returns job from HTTP service', async () => {
      const mockJob = {
        id: 'job-1',
        status: PeerlyJobStatus.ACTIVE,
        leads_remaining: 42,
      }
      mockHttpService.get.mockResolvedValue({ data: mockJob })

      const result = await service.getJob('job-1')

      expect(result).toEqual(mockJob)
      expect(mockHttpService.get).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.anything(),
      )
    })

    // The status sweep polls one job per open outreach in sequence, so an
    // unresponsive vendor must cost this read seconds, not the minutes that
    // four 60-second attempts would take.
    it('bounds the read with its own deadline', async () => {
      mockHttpService.get.mockResolvedValue({
        data: {
          id: 'job-1',
          status: PeerlyJobStatus.ACTIVE,
          leads_remaining: 0,
        },
      })

      await service.getJob('job-1')

      const config = mockHttpService.get.mock.calls[0]?.[1]
      expect(config.timeout).toBe(P2P_JOB_READ_TIMEOUT_MS)
      expect(config.signal).toBeInstanceOf(AbortSignal)
      expect(config.signal.aborted).toBe(false)
    })

    it('throws BadGatewayException when retrieval fails', async () => {
      mockHttpService.get.mockRejectedValue(new Error('API error'))

      await expect(service.getJob('job-1')).rejects.toThrow(BadGatewayException)
    })

    // The outreach-completion sweep (OutreachCompletionService) drives a
    // status write off `start_date`; a malformed vendor payload must
    // 502 rather than silently mis-driving that transition. This exercises
    // the real GetJobResponseDto parse — the file's other tests stub
    // validateResponse as a blind passthrough, which would hide a schema
    // regression here.
    it('throws BadGatewayException when the job response fails GetJobResponseDto validation', async () => {
      mockHttpService.get.mockResolvedValue({
        data: { id: 'job-1', status: PeerlyJobStatus.ACTIVE },
      })
      mockHttpService.validateResponse.mockImplementationOnce((data, dto) =>
        (dto as typeof GetJobResponseDto).create(data),
      )

      await expect(service.getJob('job-1')).rejects.toThrow(BadGatewayException)
    })

    // end_date is Peerly's reply window and drives no status any more, but
    // the schema still parses the job narrowly: a payload missing a field
    // Peerly always sends is a shape change worth a 502, not a silent pass.
    it('throws BadGatewayException when the job response lacks end_date', async () => {
      mockHttpService.get.mockResolvedValue({
        data: {
          id: 'job-1',
          status: PeerlyJobStatus.ACTIVE,
          leads_remaining: 0,
        },
      })
      mockHttpService.validateResponse.mockImplementationOnce((data, dto) =>
        (dto as typeof GetJobResponseDto).create(data),
      )

      await expect(service.getJob('job-1')).rejects.toThrow(BadGatewayException)
    })

    // start_date drives both the completion sweep's not-started hold and
    // its completion predicate (ENG-11157): a missing value must 502 the
    // poll, never parse to Invalid Date and skip the pending guard.
    it('throws BadGatewayException when the job response lacks start_date', async () => {
      mockHttpService.get.mockResolvedValue({
        data: {
          id: 'job-1',
          status: PeerlyJobStatus.ACTIVE,
          leads_remaining: 0,
          end_date: '2026-09-07',
        },
      })
      mockHttpService.validateResponse.mockImplementationOnce((data, dto) =>
        (dto as typeof GetJobResponseDto).create(data),
      )

      await expect(service.getJob('job-1')).rejects.toThrow(BadGatewayException)
    })
  })

  describe('updateJobSchedule', () => {
    const activeJob = {
      id: 'job-1',
      status: 'active',
      leads_remaining: 5,
      can_use_mms: true,
      start_date: '2026-09-10',
      end_date: '2026-09-10',
      templates: [
        {
          id: 't1',
          title: 'Default Template',
          text: 'Hello {first_name}',
          is_default: true,
          media: { media_id: 'm1', media_type: 'IMAGE', title: 'img' },
        },
      ],
    }

    it('mints a schedule and PUTs the new window echoing job state', async () => {
      mockHttpService.get.mockResolvedValueOnce({ data: activeJob })

      await service.updateJobSchedule({
        jobId: 'job-1',
        campaignId: 42,
        date: '2026-10-01',
        startTime: '18:00',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(
          'GP P2P - Campaign 42 - 2026-10-01 18:00 US/Eastern - ',
        ),
        '18:00',
        'US/Eastern',
      )
      expect(mockHttpService.put).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.objectContaining({
          status: 'active',
          can_use_mms: true,
          schedule_id: 99999,
          start_date: '2026-10-01',
          end_date: '2026-10-14',
          templates: [
            {
              is_default: true,
              title: 'Default Template',
              text: 'Hello {first_name}',
              media: { media_type: 'IMAGE', media_id: 'm1', title: 'img' },
            },
          ],
        }),
      )
    })

    it('routes a createSchedule failure through the shared error handler', async () => {
      mockHttpService.get.mockResolvedValueOnce({ data: activeJob })
      mockScheduleService.createSchedule.mockRejectedValueOnce(
        new Error('schedule create failed'),
      )

      await expect(
        service.updateJobSchedule({
          jobId: 'job-1',
          campaignId: 42,
          date: '2026-10-01',
          startTime: '09:00',
        }),
      ).rejects.toThrow(BadGatewayException)
      expect(mockErrorHandling.handleApiError).toHaveBeenCalled()
      expect(mockHttpService.put).not.toHaveBeenCalled()
    })

    it('routes a reschedule PUT failure through the shared error handler', async () => {
      mockHttpService.get.mockResolvedValueOnce({ data: activeJob })
      mockHttpService.put.mockRejectedValueOnce(new Error('vendor down'))

      await expect(
        service.updateJobSchedule({
          jobId: 'job-1',
          campaignId: 42,
          date: '2026-10-01',
          startTime: '09:00',
        }),
      ).rejects.toThrow(BadGatewayException)
      expect(mockErrorHandling.handleApiError).toHaveBeenCalled()
    })
  })

  describe('activateJob', () => {
    const pausedJob = {
      id: 'job-1',
      status: 'paused',
      leads_remaining: 5,
      can_use_mms: true,
      start_date: '2026-09-10',
      end_date: '2026-09-10',
      templates: [
        {
          id: 't1',
          title: 'Default Template',
          text: 'Hello {first_name}',
          is_default: true,
          media: { media_id: 'm1', media_type: 'IMAGE', title: 'img' },
        },
      ],
    }

    it('sets status active and echoes the existing templates', async () => {
      mockHttpService.get.mockResolvedValueOnce({ data: pausedJob })

      await service.activateJob('job-1')

      expect(mockHttpService.put).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.objectContaining({
          status: 'active',
          can_use_mms: true,
          end_date: '2026-09-23',
          templates: [
            {
              is_default: true,
              title: 'Default Template',
              text: 'Hello {first_name}',
              media: { media_type: 'IMAGE', media_id: 'm1', title: 'img' },
            },
          ],
        }),
      )
    })

    it('re-mints the schedule when the job predates the honored send time', async () => {
      mockHttpService.get.mockResolvedValueOnce({
        data: {
          ...pausedJob,
          schedule_details: {
            schedule_id: 11,
            is_global: 1,
            schedule_name:
              'GP P2P - Campaign 42 - 2026-09-10 - 2026-09-01T00:00:00Z',
          },
        },
      })

      await service.activateJob('job-1', {
        campaignId: 42,
        date: '2026-09-10',
        startTime: '18:00',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(
          'GP P2P - Campaign 42 - 2026-09-10 18:00 US/Eastern - ',
        ),
        '18:00',
        'US/Eastern',
      )
      expect(mockHttpService.put).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.objectContaining({
          status: 'active',
          schedule_id: 99999,
          start_date: '2026-09-10',
          end_date: '2026-09-23',
        }),
      )
    })

    it('still activates when the aligned schedule cannot be minted', async () => {
      mockHttpService.get.mockResolvedValueOnce({
        data: {
          ...pausedJob,
          schedule_details: {
            schedule_id: 11,
            is_global: 1,
            schedule_name:
              'GP P2P - Campaign 42 - 2026-09-10 - 2026-09-01T00:00:00Z',
          },
        },
      })
      mockScheduleService.createSchedule.mockRejectedValueOnce(
        new BadGatewayException('schedule create failed'),
      )

      await service.activateJob('job-1', {
        campaignId: 42,
        date: '2026-09-10',
        startTime: '18:00',
      })

      const [, body] = mockHttpService.put.mock.calls.at(-1) as [
        string,
        Record<string, unknown>,
      ]
      expect(body.status).toBe('active')
      expect(body).not.toHaveProperty('schedule_id')
    })

    it('keeps a schedule already minted for the same window', async () => {
      mockHttpService.get.mockResolvedValueOnce({
        data: {
          ...pausedJob,
          schedule_details: {
            schedule_id: 11,
            is_global: 1,
            schedule_name:
              'GP P2P - Campaign 42 - 2026-09-10 18:00 US/Eastern - 2026-09-01T00:00:00Z',
          },
        },
      })

      await service.activateJob('job-1', {
        campaignId: 42,
        date: '2026-09-10',
        startTime: '18:00',
      })

      expect(mockScheduleService.createSchedule).not.toHaveBeenCalled()
      const [, body] = mockHttpService.put.mock.calls.at(-1) as [
        string,
        Record<string, unknown>,
      ]
      expect(body).not.toHaveProperty('schedule_id')
      expect(body.status).toBe('active')
    })

    it('re-mints a LOCAL-era schedule whose marker carries no zone', async () => {
      // Minted before the window was read in the candidate's zone: right
      // hours, but Peerly applies them per contact. The canvasser request
      // now books the candidate zone, so the Schedule must follow or the
      // two vendor windows disagree.
      mockHttpService.get.mockResolvedValueOnce({
        data: {
          ...pausedJob,
          schedule_details: {
            schedule_id: 11,
            is_global: 1,
            schedule_name:
              'GP P2P - Campaign 42 - 2026-09-10 18:00 - 2026-09-01T00:00:00Z',
          },
        },
      })

      await service.activateJob('job-1', {
        campaignId: 42,
        date: '2026-09-10',
        startTime: '18:00',
        state: 'TX',
      })

      expect(mockScheduleService.createSchedule).toHaveBeenCalledWith(
        expect.stringContaining(
          'GP P2P - Campaign 42 - 2026-09-10 18:00 US/Central - ',
        ),
        '18:00',
        'US/Central',
      )
      const [, body] = mockHttpService.put.mock.calls.at(-1) as [
        string,
        Record<string, unknown>,
      ]
      expect(body.schedule_id).toBe(99999)
    })

    it('omits media for a template without one', async () => {
      mockHttpService.get.mockResolvedValueOnce({
        data: {
          ...pausedJob,
          templates: [{ id: 't1', title: 'T', text: 'Hi', is_default: true }],
        },
      })

      await service.activateJob('job-1')

      const [, body] = mockHttpService.put.mock.calls.at(-1) as [
        string,
        { templates: Array<Record<string, string>> },
      ]
      expect(body.templates[0]).not.toHaveProperty('media')
    })

    it('routes an activation failure through the shared error handler', async () => {
      mockHttpService.get.mockResolvedValueOnce({ data: pausedJob })
      mockHttpService.put.mockRejectedValueOnce(new Error('vendor down'))

      await expect(service.activateJob('job-1')).rejects.toThrow(
        BadGatewayException,
      )
    })
  })

  describe('openReplySchedule', () => {
    it('moves the job to the all-hours schedule, echoing its status and templates', async () => {
      await service.openReplySchedule({
        id: 'job-1',
        status: PeerlyJobStatus.PAUSED,
        leads_remaining: 0,
        can_use_mms: true,
        start_date: '2026-09-10',
        end_date: '2026-09-10',
        templates: [
          {
            id: 't1',
            title: 'Default Template',
            text: 'Hello {first_name}',
            is_default: true,
            media: { media_id: 'm1', media_type: 'IMAGE', title: 'img' },
          },
        ],
      } as PeerlyJob)

      expect(mockHttpService.put).toHaveBeenCalledWith(
        '/1to1/jobs/job-1',
        expect.objectContaining({
          status: 'paused',
          schedule_id: P2P_REPLY_SCHEDULE_ID,
          start_date: '2026-09-10',
          end_date: '2026-09-23',
          templates: [
            {
              is_default: true,
              title: 'Default Template',
              text: 'Hello {first_name}',
              media: { media_type: 'IMAGE', media_id: 'm1', title: 'img' },
            },
          ],
        }),
      )
    })
  })

  describe('requestCanvassers', () => {
    it('derives initials from the Peerly login and books the 9-9 window', async () => {
      await service.requestCanvassers('job-1', { date: '2026-09-10' })

      expect(mockHttpService.post).toHaveBeenCalledWith(
        '/v2/p2p/job-1/request_canvassers',
        {
          requested_initials: 'JD',
          requested_date: '2026-09-10',
          requested_timeframe: 'CUSTOM',
          requested_start_time: '09:00:00',
          requested_end_time: '21:00:00',
          requested_timezone: 'US/Eastern',
        },
      )
    })

    it("reads the window in the candidate state's zone, never LOCAL", async () => {
      await service.requestCanvassers('job-1', {
        date: '2026-09-10',
        state: 'CA',
      })

      const [, body] = mockHttpService.post.mock.calls.at(-1) as [
        string,
        Record<string, string>,
      ]
      expect(body.requested_timezone).toBe('US/Pacific')
    })

    it('opens the window at the caller-supplied start time', async () => {
      await service.requestCanvassers('job-1', {
        date: '2026-09-10',
        startTime: '18:00',
      })

      expect(mockHttpService.post).toHaveBeenCalledWith(
        '/v2/p2p/job-1/request_canvassers',
        {
          requested_initials: 'JD',
          requested_date: '2026-09-10',
          requested_timeframe: 'CUSTOM',
          requested_start_time: '18:00:00',
          requested_end_time: '21:00:00',
          requested_timezone: 'US/Eastern',
        },
      )
    })

    it('omits requested_date when no date is given', async () => {
      await service.requestCanvassers('job-1')

      const [, body] = mockHttpService.post.mock.calls.at(-1) as [
        string,
        Record<string, string>,
      ]
      expect(body).not.toHaveProperty('requested_date')
      expect(body.requested_initials).toBe('JD')
    })

    it('routes an auth-user failure through the shared error handler', async () => {
      mockHttpService.getAuthenticatedUser.mockRejectedValue(
        new Error('no user in token-auth response'),
      )

      await expect(service.requestCanvassers('job-1')).rejects.toThrow(
        BadGatewayException,
      )
      expect(mockHttpService.post).not.toHaveBeenCalledWith(
        expect.stringContaining('request_canvassers'),
        expect.anything(),
      )
    })
  })

  describe('getJobDetailedStats', () => {
    const range = { startDate: '2026-08-01', endDate: '2026-09-05' }

    it('requests the v2 endpoint with a required CUSTOM date range', async () => {
      mockHttpService.get.mockResolvedValue({ data: { messages: {} } })

      await service.getJobDetailedStats('job-1', range)

      expect(mockHttpService.get).toHaveBeenCalledWith(
        '/v2/p2p/job-1/detailedstats',
        {
          params: {
            date_range: 'CUSTOM',
            start_date: range.startDate,
            end_date: range.endDate,
          },
        },
      )
    })

    it('sums sent/received/delivered counts and total cost from the response', async () => {
      mockHttpService.get.mockResolvedValue({
        data: {
          messages: { TX_SUCCESS: 10, RX_SUCCESS: 2 },
          mms_messages: { TX_SUCCESS: 3 },
          delivery_receipts: { Delivered: 8, 'Delivery Failed': 1 },
          mms_delivery_receipts: { Delivered: 2 },
          total_cost: 12.5,
        },
      })

      const result = await service.getJobDetailedStats('job-1', range)

      expect(result).toEqual({
        sentTotal: 13,
        receivedTotal: 2,
        delivered: 10,
        deliveryFailed: 1,
        deliveryUnconfirmed: 0,
        totalCost: 12.5,
      })
    })

    it('throws BadGatewayException when the vendor call fails', async () => {
      mockHttpService.get.mockRejectedValue(new Error('API error'))

      await expect(service.getJobDetailedStats('job-1', range)).rejects.toThrow(
        BadGatewayException,
      )
    })

    // Exercises the real schema parse (the suite's default validateResponse
    // is a blind passthrough): a v2 payload whose keys we don't recognize
    // must 502, not render as all-zero stats in the CAS console.
    it('rejects a response with none of the expected counter fields', async () => {
      mockHttpService.get.mockResolvedValue({
        data: { unrecognized_v2_key: { TX_SUCCESS: 10 } },
      })
      mockHttpService.validateResponse.mockImplementationOnce((data, dto) =>
        (dto as typeof JobDetailedStatsResponseDto).create(data),
      )

      await expect(service.getJobDetailedStats('job-1', range)).rejects.toThrow(
        BadGatewayException,
      )
    })
  })

  describe('sendTestMessage', () => {
    // Peerly rejects a send-test that does not name the test list the
    // number sits on, which is how the CAS test-text button shipped
    // broken: the body carried the phone alone and every click 502'd.
    it('names both the phone and its test list in the send body', async () => {
      await service.sendTestMessage('test-job-1', '5551234567', 169614)

      expect(mockHttpService.post).toHaveBeenCalledWith(
        '/1to1/jobs/test-job-1/send_test_message',
        { test_contact_phone: '5551234567', test_list_id: '169614' },
      )
    })

    it("routes a vendor rejection through the shared handler, keeping Peerly's message", async () => {
      mockHttpService.post.mockRejectedValueOnce(new Error('vendor down'))

      await expect(
        service.sendTestMessage('test-job-1', '5551234567', 169614),
      ).rejects.toThrow(BadGatewayException)
      expect(mockErrorHandling.handleApiError).toHaveBeenCalled()
    })

    const peerly400 = (message: string) =>
      new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, null, {
        data: { Error: message },
        status: 400,
        statusText: '',
        headers: {},
        config: { headers: new AxiosHeaders() },
      })

    it('marks a refusal of the typed number an expected 400', async () => {
      mockHttpService.post.mockRejectedValueOnce(
        peerly400(
          "test_contact_phone '5551234567' not in test_list_id '169614'.",
        ),
      )

      await expect(
        service.sendTestMessage('test-job-1', '5551234567', 169614),
      ).rejects.toThrow()
      expect(mockErrorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            expectedRejection: true,
            httpExceptionClass: BadRequestException,
          }),
        }),
      )
    })

    it('leaves an unrecognized 400 a fault', async () => {
      mockHttpService.post.mockRejectedValueOnce(
        peerly400("'test_list_id' is a required parameter"),
      )

      await expect(
        service.sendTestMessage('test-job-1', '5551234567', 169614),
      ).rejects.toThrow()
      expect(mockErrorHandling.handleApiError).toHaveBeenCalledWith(
        expect.objectContaining({ context: undefined }),
      )
    })
  })
})
