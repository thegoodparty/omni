import { NotFoundException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { PinoLogger } from 'nestjs-pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import type { RaceNode } from '../types/ballotReady.types'
import { BallotReadyService } from './ballotReady.service'
import { ElectionsService } from './elections.service'
import { RacesService } from './races.service'

describe('RacesService', () => {
  let service: RacesService
  let logger: ReturnType<typeof createMockLogger>
  let electionsService: {
    searchPositions: ReturnType<typeof vi.fn>
    getZipCodesByBrPositionId: ReturnType<typeof vi.fn>
    getRaceFullById: ReturnType<typeof vi.fn>
  }
  let ballotReadyService: {
    fetchRaceById: ReturnType<typeof vi.fn>
    fetchRaceNormalizedPosition: ReturnType<typeof vi.fn>
    fetchRaceByPositionAndDate: ReturnType<typeof vi.fn>
  }

  beforeEach(async () => {
    electionsService = {
      searchPositions: vi.fn(),
      getZipCodesByBrPositionId: vi.fn(),
      getRaceFullById: vi.fn(),
    }
    ballotReadyService = {
      fetchRaceById: vi.fn(),
      fetchRaceNormalizedPosition: vi.fn(),
      fetchRaceByPositionAndDate: vi.fn(),
    }
    logger = createMockLogger()

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RacesService,
        {
          provide: BallotReadyService,
          useValue: ballotReadyService,
        },
        {
          provide: ElectionsService,
          useValue: electionsService,
        },
        { provide: PinoLogger, useValue: logger },
      ],
    }).compile()

    service = module.get<RacesService>(RacesService)

    vi.clearAllMocks()
  })

  describe('getRacesByZip', () => {
    it('returns ZipToPosition rows from election-api unchanged', async () => {
      const sampleRow = {
        id: 'ztp-1',
        brPositionId: 'br-pos-1',
        position: { name: 'Mayor', level: 'City', state: 'CA' },
        election: { electionDay: '2026-11-03' },
        city: 'Beverly Hills',
        district: null,
      }
      electionsService.searchPositions.mockResolvedValue([sampleRow])

      const result = await service.getRacesByZip({ zipcode: '90210' })

      expect(electionsService.searchPositions).toHaveBeenCalledWith(
        expect.objectContaining({
          zip: '90210',
          displayOfficeLevels: undefined,
        }),
      )
      expect(result).toEqual([sampleRow])
    })

    it('passes expanded displayOfficeLevels for level=Local', async () => {
      electionsService.searchPositions.mockResolvedValue([])
      await service.getRacesByZip({ zipcode: '90210', level: 'Local' })
      expect(electionsService.searchPositions).toHaveBeenCalledWith(
        expect.objectContaining({
          displayOfficeLevels: ['Local', 'Township'],
        }),
      )
    })

    it('passes timeframe through to searchPositions', async () => {
      electionsService.searchPositions.mockResolvedValue([])
      await service.getRacesByZip({
        zipcode: '90210',
        timeframe: 'past',
      })
      expect(electionsService.searchPositions).toHaveBeenCalledWith(
        expect.objectContaining({
          timeframe: 'past',
        }),
      )
    })

    it('passes name through to searchPositions', async () => {
      electionsService.searchPositions.mockResolvedValue([])
      await service.getRacesByZip({ zipcode: '90210', name: 'mayor' })
      expect(electionsService.searchPositions).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'mayor' }),
      )
    })

    it('passes officeType through to searchPositions', async () => {
      electionsService.searchPositions.mockResolvedValue([])
      await service.getRacesByZip({
        zipcode: '90210',
        officeType: ['Mayor'],
      })
      expect(electionsService.searchPositions).toHaveBeenCalledWith(
        expect.objectContaining({ officeType: ['Mayor'] }),
      )
    })
  })

  describe('getRaceByPositionAndDate', () => {
    it('returns 404 when BR returns nothing', async () => {
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(null)
      await expect(
        service.getRaceByPositionAndDate({
          brPositionId: 'x',
          electionDate: '2026-11-03',
        }),
      ).rejects.toBeInstanceOf(NotFoundException)
    })

    it('returns the BR race node when found', async () => {
      const fakeNode = {
        id: 'race-1',
        isPrimary: false,
        filingPeriods: [],
        position: {
          id: 'p',
          name: 'Mayor',
          level: 'CITY',
          state: 'CA',
          partisanType: 'nonpartisan',
          hasPrimary: false,
          electionFrequencies: [{ frequency: [4] }],
          normalizedPosition: { name: 'Mayor' },
          mtfcc: null,
          geoId: null,
          subAreaName: null,
          subAreaValue: null,
          tier: null,
        },
        election: {
          id: 'e-1',
          electionDay: '2026-11-03',
          name: 'General',
          state: 'CA',
          timezone: 'America/Los_Angeles',
          primaryElectionDate: null,
          primaryElectionId: null,
        },
        city: null,
      }
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(
        fakeNode as unknown as RaceNode,
      )
      const result = await service.getRaceByPositionAndDate({
        brPositionId: 'p',
        electionDate: '2026-11-03',
      })
      expect(result.id).toBe('race-1')
      expect(result.position.name).toBe('Mayor')
      expect(result.election.electionDay).toBe('2026-11-03')
    })
  })

  describe('getListedRaceById', () => {
    // What the snapshot read returns for a listed office: the fields the
    // elections database carries, and none of the BallotReady-only ones.
    const listedRace = () => ({
      id: 'br-race-hash',
      brHashId: 'br-race-hash',
      isPrimary: false,
      position: {
        id: 'p',
        name: 'City Council - District 4',
        level: 'CITY',
        state: 'FL',
        partisanType: 'nonpartisan',
        electionFrequencies: [{ frequency: [4] }],
        normalizedPosition: { name: 'City Council' },
        geoId: 'geo-1',
        subAreaName: 'District',
        subAreaValue: '4',
      },
      election: { electionDay: '2027-11-02', state: 'FL' },
      filingPeriods: [{ startOn: '2027-08-01', endOn: '2027-09-15' }],
      city: 'Miami',
    })

    const liveNode = () => ({
      id: 'br-race-hash',
      isPrimary: false,
      filingPeriods: [],
      position: {
        id: 'p',
        name: 'City Council - District 4',
        level: 'CITY',
        state: 'FL',
        partisanType: 'nonpartisan',
        hasPrimary: false,
        electionFrequencies: [{ frequency: [4] }],
        normalizedPosition: { name: 'City Council' },
        mtfcc: 'G4000',
        geoId: 'geo-1',
        subAreaName: 'District',
        subAreaValue: '4',
        tier: '1',
      },
      election: {
        id: 'e-1',
        electionDay: '2027-11-02',
        name: 'Miami General Election',
        state: 'FL',
        timezone: 'America/New_York',
        primaryElectionDate: null,
        primaryElectionId: null,
      },
      city: 'Miami',
    })

    it('serves the elections-db row when BallotReady has no race for it', async () => {
      electionsService.getRaceFullById.mockResolvedValue(listedRace())
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(null)

      const result = await service.getListedRaceById('race-1')

      expect(result.id).toBe('br-race-hash')
      expect(result.election.electionDay).toBe('2027-11-02')
      expect(result.position.name).toBe('City Council - District 4')
      expect(result.city).toBe('Miami')
      expect(logger.warn).toHaveBeenCalled()
    })

    it('serves the elections-db row when the BallotReady lookup throws', async () => {
      electionsService.getRaceFullById.mockResolvedValue(listedRace())
      ballotReadyService.fetchRaceByPositionAndDate.mockRejectedValue(
        new Error('GraphQL down'),
      )

      await expect(service.getListedRaceById('race-1')).resolves.toEqual(
        listedRace(),
      )
    })

    it('lets BallotReady supply the fields the snapshot cannot carry', async () => {
      electionsService.getRaceFullById.mockResolvedValue(listedRace())
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(
        liveNode() as unknown as RaceNode,
      )

      const result = await service.getListedRaceById('race-1')

      expect(
        ballotReadyService.fetchRaceByPositionAndDate,
      ).toHaveBeenCalledWith({
        brPositionId: 'p',
        electionDate: '2027-11-02',
      })
      expect(result.election.id).toBe('e-1')
      expect(result.election.name).toBe('Miami General Election')
      expect(result.position.hasPrimary).toBe(false)
      expect(result.position.mtfcc).toBe('G4000')
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('puts one hash on both fields when the live race differs from the snapshot', async () => {
      electionsService.getRaceFullById.mockResolvedValue(listedRace())
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue({
        ...liveNode(),
        id: 'br-rerolled-hash',
      } as unknown as RaceNode)

      const result = await service.getListedRaceById('race-1')

      // Both pickers persist a race hash — one takes `id`, the other
      // `brHashId` — and every gp-api reader resolves it against our own
      // `Race.br_hash_id`, which is the snapshot's record of the listed office.
      expect(result.id).toBe('br-race-hash')
      expect(result.brHashId).toBe('br-race-hash')
    })

    it('gives a hashless snapshot row the live BallotReady hash', async () => {
      electionsService.getRaceFullById.mockResolvedValue({
        ...listedRace(),
        id: 'race-uuid-1',
        brHashId: null,
      })
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(
        liveNode() as unknown as RaceNode,
      )

      const result = await service.getListedRaceById('race-1')

      // The live `id` is itself a BallotReady race hash, so the row keeps the
      // identity every downstream reader resolves.
      expect(result.brHashId).toBe('br-race-hash')
    })

    it('404s rather than hand over the elections-db id when no hash exists', async () => {
      electionsService.getRaceFullById.mockResolvedValue({
        ...listedRace(),
        id: 'race-uuid-1',
        brHashId: null,
      })
      ballotReadyService.fetchRaceByPositionAndDate.mockResolvedValue(null)

      await expect(service.getListedRaceById('race-1')).rejects.toThrow(
        NotFoundException,
      )
      expect(logger.warn).toHaveBeenCalled()
    })

    it('404s and logs when the snapshot has no such race', async () => {
      electionsService.getRaceFullById.mockResolvedValue(null)

      await expect(service.getListedRaceById('race-1')).rejects.toThrow(
        NotFoundException,
      )
      expect(
        ballotReadyService.fetchRaceByPositionAndDate,
      ).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('getZipCodesByRaceId', () => {
    it('resolves raceId via BallotReady then asks election-api for zips', async () => {
      ballotReadyService.fetchRaceById.mockResolvedValue({
        node: { position: { id: 'br-pos-1' } },
      })
      electionsService.getZipCodesByBrPositionId.mockResolvedValue([
        '90210',
        '90211',
      ])

      const result = await service.getZipCodesByRaceId('race-1')

      expect(ballotReadyService.fetchRaceById).toHaveBeenCalledWith('race-1')
      expect(electionsService.getZipCodesByBrPositionId).toHaveBeenCalledWith(
        'br-pos-1',
      )
      expect(result).toEqual(['90210', '90211'])
    })

    it('throws NotFoundException when BallotReady returns no race', async () => {
      ballotReadyService.fetchRaceById.mockResolvedValue(null)

      await expect(service.getZipCodesByRaceId('race-missing')).rejects.toThrow(
        NotFoundException,
      )
      expect(electionsService.getZipCodesByBrPositionId).not.toHaveBeenCalled()
    })

    it('throws NotFoundException when race has no position id', async () => {
      ballotReadyService.fetchRaceById.mockResolvedValue({
        node: { position: null },
      })

      await expect(service.getZipCodesByRaceId('race-1')).rejects.toThrow(
        NotFoundException,
      )
      expect(electionsService.getZipCodesByBrPositionId).not.toHaveBeenCalled()
    })
  })
})
