import { BadGatewayException, GatewayTimeoutException } from '@nestjs/common'
import { Test, TestingModule } from '@nestjs/testing'
import { HttpService } from '@nestjs/axios'
import { metrics } from '@opentelemetry/api'
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics'
import { AxiosError } from 'axios'
import {
  EVENT_LOOP_REPLAY_PROBE_PATH,
  measureEventLoopReplay,
} from '@/shared/test-utils/eventLoopReplay'
import JSZip from 'jszip'
import { PinoLogger } from 'nestjs-pino'
import { once } from 'node:events'
import { createServer, get, type IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { of, throwError } from 'rxjs'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_CDR_REPORT_BYTES,
  PeerlyJobResultsService,
} from './peerlyJobResults.service'
import { PeerlyHttpService } from './peerlyHttp.service'
import { CDR_HEADERS, csvOf } from './peerlyReportCsv.fixture'

const JOB_ID = '9FFzaTFvt67QZpxzPp52'
const WINDOW = { startDate: '2026-07-01', endDate: '2026-07-18' }

const QR_HEADERS = [
  'date',
  'conversation_id',
  'agent_id',
  'agent_name',
  'agent_email',
  'from_did',
  'lead_phone',
  'sublist_id',
  'extern_id',
  'first_name',
  'mid_name',
  'last_name',
  'suffix',
  'address1',
  'address2',
  'city',
  'state',
  'zip',
  'email',
  'aux_data1',
  'aux_data2',
  'aux_data3',
  'aux_data4',
  'aux_data5',
  'optout',
] as const

// Redacted phone shapes match the ENG-10727 dev capture: bare 11-digit.
const cdrCsv = csvOf(CDR_HEADERS, [
  {
    Timestamp: '2025-08-20 10:23:46',
    Direction: 'sent',
    From: '16255550100',
    To: '13255550101',
    Content: 'EARLY VOTING IS HERE',
    Result: 'SUCCESS',
  },
  {
    Timestamp: '2025-08-20 10:25:00',
    Direction: 'received',
    From: '13255550101',
    To: '16255550100',
    Content: 'STOP',
  },
  {
    Timestamp: '2025-08-20 10:26:00',
    Direction: ' Sent ',
    From: '16255550100',
    To: '13255550101',
    Content: 'You are unsubscribed',
  },
])

// The real download is an axios stream; small chunks make the parser see
// rows split across chunk boundaries the way a network body arrives.
const streamOf = (body: string): Readable =>
  Readable.from(body.match(/[\s\S]{1,16}/g) ?? [])

const zipOf = async (csv: string): Promise<Buffer> => {
  const zip = new JSZip()
  zip.file(`${JOB_ID}-report.csv`, csv)
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('PeerlyJobResultsService', () => {
  let peerlyResultsService: PeerlyJobResultsService
  let metricExporter: InMemoryMetricExporter
  let meterProvider: MeterProvider
  let meter: ReturnType<MeterProvider['getMeter']>
  let mockPeerlyHttp: {
    get: ReturnType<typeof vi.fn>
    validateResponse: ReturnType<typeof vi.fn>
  }
  let mockDownloadHttp: { get: ReturnType<typeof vi.fn> }

  const mockReportLink = (link: string) => {
    mockPeerlyHttp.get.mockResolvedValue({
      data: { result: 'success', link },
    })
  }

  const metricPoints = async () => {
    await meterProvider.forceFlush()
    return metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .flatMap(({ descriptor, dataPoints }) =>
        dataPoints.map(({ attributes, value }) => ({
          name: descriptor.name,
          attributes,
          value: typeof value === 'number' ? value : value.sum,
        })),
      )
  }

  beforeEach(async () => {
    metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA)
    meterProvider = new MeterProvider({
      readers: [
        new PeriodicExportingMetricReader({
          exporter: metricExporter,
          exportIntervalMillis: 3_600_000,
        }),
      ],
    })
    mockPeerlyHttp = {
      get: vi.fn(),
      // Mirrors the real validateResponse: run the DTO, convert failures to
      // a BadGatewayException.
      validateResponse: vi
        .fn()
        .mockImplementation(
          (
            data,
            dto: { create: (input: typeof data) => typeof data },
            context: string,
          ) => {
            try {
              return dto.create(data)
            } catch {
              throw new BadGatewayException(
                `Invalid ${context} response from Peerly API`,
              )
            }
          },
        ),
    }
    mockDownloadHttp = { get: vi.fn() }

    meter = meterProvider.getMeter('gp-api')
    vi.spyOn(metrics, 'getMeter').mockReturnValue(meter)
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeerlyJobResultsService,
        { provide: PinoLogger, useValue: createMockLogger() },
        { provide: PeerlyHttpService, useValue: mockPeerlyHttp },
        { provide: HttpService, useValue: mockDownloadHttp },
      ],
    }).compile()
    peerlyResultsService = module.get(PeerlyJobResultsService)
  })

  afterEach(async () => {
    vi.mocked(metrics.getMeter).mockRestore()
    await meterProvider.shutdown()
  })

  describe('fetchInboundCdrRows', () => {
    const CDR_LINK = 'https://storage.googleapis.com/cdr-reports-v2/x.csv'
    const nearCapReplay = process.env.EVENT_LOOP_REPLAY_PEERLY_NEAR_CAP === '1'
    const replayBytes = nearCapReplay ? 450 * 1024 * 1024 : 61_000_000
    const replaySize = nearCapReplay ? '450 MiB' : '61 MB'

    it.skipIf(!process.env.EVENT_LOOP_REPLAY_LOG).each(['loopback', 'eager'])(
      `replays a ${replaySize} Peerly report over %s`,
      async (delivery) => {
        mockReportLink(CDR_LINK)
        const sent = { Direction: 'sent', Content: 'x'.repeat(140) }
        const reply = { Direction: 'received', Content: 'synthetic reply' }
        const block =
          '\n' +
          csvOf(CDR_HEADERS, [...Array.from({ length: 99 }, () => sent), reply])
            .split('\n')
            .slice(1)
            .join('\n')
        const header = CDR_HEADERS.join(',')
        const blocks = Math.floor((replayBytes - header.length) / block.length)
        const csv = Buffer.allocUnsafe(header.length + block.length * blocks)
        csv.write(header)
        csv.fill(block, header.length)
        const fetchRows = (body: Readable) => {
          mockDownloadHttp.get.mockReturnValue(of({ data: body }))
          return peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW)
        }

        const chunks = function* () {
          const size = 64 * 1024
          for (let offset = 0; offset < csv.length; offset += size) {
            yield csv.subarray(offset, offset + size)
          }
        }
        const server = createServer((request, response) => {
          if (request.url === EVENT_LOOP_REPLAY_PROBE_PATH) {
            response.end('ok')
            return
          }
          response.setHeader('Content-Length', csv.length)
          response.end(csv)
        })
        try {
          await once(server.listen(0, '127.0.0.1'), 'listening')
          const address = server.address()
          if (!address || typeof address === 'string') {
            throw new Error('Peerly replay server has no TCP port')
          }
          const origin = `http://127.0.0.1:${address.port}`
          const rows = await measureEventLoopReplay(
            `Peerly ${delivery}`,
            async () => {
              if (delivery === 'eager')
                return fetchRows(Readable.from(chunks()))

              const response = await new Promise<IncomingMessage>(
                (resolve, reject) => {
                  get(origin, { agent: false }, resolve).on('error', reject)
                },
              )
              return fetchRows(response)
            },
            new URL(EVENT_LOOP_REPLAY_PROBE_PATH, origin),
          )
          expect(csv.length).toBeGreaterThan(replayBytes - block.length)
          expect(csv.length).toBeLessThanOrEqual(replayBytes)
          expect(rows).toHaveLength(blocks)
          expect(rows[0]?.Content).toBe('synthetic reply')
        } finally {
          if (server.listening) {
            server.closeAllConnections()
            await new Promise<void>((resolve) => server.close(() => resolve()))
          }
        }
      },
    )

    it('streams the report and returns only the inbound rows', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(of({ data: streamOf(cdrCsv) }))

      const rows = await peerlyResultsService.fetchInboundCdrRows(
        JOB_ID,
        WINDOW,
      )

      expect(mockPeerlyHttp.get).toHaveBeenCalledWith(
        `/v2/p2p/${JOB_ID}/cdrs`,
        {
          params: {
            date_range: 'CUSTOM',
            start_date: WINDOW.startDate,
            end_date: WINDOW.endDate,
            show_headers: true,
          },
        },
      )
      expect(mockDownloadHttp.get).toHaveBeenCalledWith(
        CDR_LINK,
        expect.objectContaining({ responseType: 'stream' }),
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]?.Direction).toBe('received')
      expect(rows[0]?.From).toBe('13255550101')
      expect(rows[0]?.Content).toBe('STOP')
      expect(rows[0]?.['Media Url']).toBe('')
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'cdr', outcome: 'complete' },
          value: 1,
        },
        {
          name: 'peerly.report.body.size',
          attributes: { report: 'cdr' },
          value: Buffer.byteLength(cdrCsv),
        },
        {
          name: 'peerly.report.rows',
          attributes: { report: 'cdr', row_kind: 'input' },
          value: 3,
        },
        {
          name: 'peerly.report.rows',
          attributes: { report: 'cdr', row_kind: 'retained' },
          value: 1,
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'cdr',
            outcome: 'complete',
            phase: 'stream_parse',
          },
          value: expect.any(Number),
        },
      ])
    })

    it('returns parsed rows if metric initialization throws', async () => {
      vi.mocked(metrics.getMeter).mockImplementationOnce(() => {
        throw new Error('Metrics provider unavailable')
      })
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(of({ data: streamOf(cdrCsv) }))

      const rows = await peerlyResultsService.fetchInboundCdrRows(
        JOB_ID,
        WINDOW,
      )

      expect(rows.map((row) => row.Content)).toEqual(['STOP'])
    })

    it('preserves the report failure if recording a metric throws', async () => {
      const createCounter = vi.spyOn(meter, 'createCounter').mockReturnValue({
        add: () => {
          throw new Error('Metrics recording failed')
        },
      })
      mockPeerlyHttp.get.mockRejectedValue(
        new AxiosError('Timed out', AxiosError.ETIMEDOUT),
      )

      try {
        await expect(
          peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
        ).rejects.toBeInstanceOf(GatewayTimeoutException)
        expect(createCounter).toHaveBeenCalled()
      } finally {
        createCounter.mockRestore()
      }
    })

    it('strips columns the schema does not model', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(
        of({
          data: streamOf(
            csvOf(
              [...CDR_HEADERS, 'Carrier'],
              [{ Direction: 'received', From: '13255550101', Carrier: 'x' }],
            ),
          ),
        }),
      )

      const rows = await peerlyResultsService.fetchInboundCdrRows(
        JOB_ID,
        WINDOW,
      )

      expect(rows).toHaveLength(1)
      expect(rows[0]).not.toHaveProperty('Carrier')
    })

    it('returns no rows for a zero-traffic job (header-only CSV)', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(
        of({ data: streamOf(csvOf(CDR_HEADERS, [])) }),
      )

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).resolves.toEqual([])
    })

    it('throws a BadGatewayException when the report-link response has no link', async () => {
      mockPeerlyHttp.get.mockResolvedValue({ data: { result: 'error' } })

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(mockDownloadHttp.get).not.toHaveBeenCalled()
    })

    it('rejects a report link on a non-GCS/S3 host without fetching it', async () => {
      mockReportLink('http://169.254.169.254/latest/meta-data/')

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(mockDownloadHttp.get).not.toHaveBeenCalled()
    })

    it('throws a BadGatewayException when the report download fails', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(
        throwError(() => new Error('403 signature expired')),
      )

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
    })

    it('throws a BadGatewayException when the body fails mid-stream', async () => {
      mockReportLink(CDR_LINK)
      const body = new Readable({ read: () => undefined })
      body.push(`${CDR_HEADERS.join(',')}\n`)
      setImmediate(() => body.destroy(new Error('socket hang up')))
      mockDownloadHttp.get.mockReturnValue(of({ data: body }))

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'cdr', outcome: 'failed' },
          value: 1,
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'cdr',
            outcome: 'failed',
            phase: 'stream_parse',
          },
          value: expect.any(Number),
        },
      ])
    })

    it('throws a BadGatewayException when an inbound row is missing expected columns', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(
        of({ data: streamOf('Timestamp,Direction\n2025-08-20,received') }),
      )

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
    })

    it('drops outbound rows before validating them', async () => {
      mockReportLink(CDR_LINK)
      mockDownloadHttp.get.mockReturnValue(
        of({ data: streamOf('Timestamp,Direction\n2025-08-20,sent') }),
      )

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).resolves.toEqual([])
    })

    it('yields inside an oversized chunk without splitting a quoted row', async () => {
      mockReportLink(CDR_LINK)
      const content = 'café\r\n'.repeat(12_000)
      const csv = csvOf(CDR_HEADERS, [
        { Direction: 'received', Content: `"${content}"` },
        { Direction: 'received', Content: 'second reply' },
      ])
      let yielded = false
      const chunks = function* () {
        setImmediate(() => {
          yielded = true
        })
        yield Buffer.from(csv)
      }
      mockDownloadHttp.get.mockReturnValue(
        of({ data: Readable.from(chunks()) }),
      )

      const rows = await peerlyResultsService.fetchInboundCdrRows(
        JOB_ID,
        WINDOW,
      )

      expect(yielded).toBe(true)
      expect(rows.map((row) => row.Content)).toEqual([content, 'second reply'])
    })

    it('aborts with a BadGatewayException once the body passes the byte cap', async () => {
      mockReportLink(CDR_LINK)
      // allocUnsafe leaves the pages untouched, so the oversized chunk costs
      // no real memory; the cap trips before the parser ever sees it.
      mockDownloadHttp.get.mockReturnValue(
        of({
          data: Readable.from([
            Buffer.from(`${CDR_HEADERS.join(',')}\n`),
            Buffer.allocUnsafe(MAX_CDR_REPORT_BYTES),
          ]),
        }),
      )

      await expect(
        peerlyResultsService.fetchInboundCdrRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'cdr', outcome: 'capped' },
          value: 1,
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'cdr',
            outcome: 'capped',
            phase: 'stream_parse',
          },
          value: expect.any(Number),
        },
      ])
    })
  })

  describe('fetchQuestionResponseRows', () => {
    it('unzips the report and strips dynamic per-question columns', async () => {
      const qrCsv = csvOf(
        [...QR_HEADERS, 'Do you support Jane?'],
        [
          {
            date: '2025-08-20 10:25:00',
            lead_phone: '13255550101',
            optout: 'true',
            'Do you support Jane?': 'yes',
          },
        ],
      )
      mockReportLink('https://ivr-platform-reports.s3.amazonaws.com/x.csv.zip')
      const archive = await zipOf(qrCsv)
      mockDownloadHttp.get.mockReturnValue(of({ data: archive }))

      const rows = await peerlyResultsService.fetchQuestionResponseRows(
        JOB_ID,
        WINDOW,
      )

      expect(mockPeerlyHttp.get).toHaveBeenCalledWith(
        `/1to1/jobs/${JOB_ID}/questionresponses`,
        {
          params: {
            date_range: 'CUSTOM',
            start_date: WINDOW.startDate,
            end_date: WINDOW.endDate,
            show_headers: true,
          },
        },
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]?.lead_phone).toBe('13255550101')
      expect(rows[0]?.optout).toBe('true')
      expect(rows[0]).not.toHaveProperty('Do you support Jane?')
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'question_responses', outcome: 'complete' },
          value: 1,
        },
        {
          name: 'peerly.report.body.size',
          attributes: { report: 'question_responses' },
          value: archive.length,
        },
        {
          name: 'peerly.report.rows',
          attributes: { report: 'question_responses', row_kind: 'input' },
          value: 1,
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'question_responses',
            outcome: 'complete',
            phase: 'zip_decode',
          },
          value: expect.any(Number),
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'question_responses',
            outcome: 'complete',
            phase: 'csv_parse',
          },
          value: expect.any(Number),
        },
      ])
    })

    it('sends a per-call timeout and turns off retries when asked', async () => {
      mockReportLink('https://ivr-platform-reports.s3.amazonaws.com/x.csv.zip')
      mockDownloadHttp.get.mockReturnValue(
        of({ data: await zipOf(csvOf(QR_HEADERS, [])) }),
      )

      await peerlyResultsService.fetchQuestionResponseRows(JOB_ID, WINDOW, {
        timeoutMs: 180000,
        retry: false,
      })

      expect(mockPeerlyHttp.get).toHaveBeenCalledWith(
        `/1to1/jobs/${JOB_ID}/questionresponses`,
        expect.objectContaining({ timeout: 180000 }),
        { retry: false },
      )
    })

    it('throws a GatewayTimeoutException when Peerly times out building the report', async () => {
      mockPeerlyHttp.get.mockRejectedValue(
        new AxiosError('timeout of 180000ms exceeded', AxiosError.ECONNABORTED),
      )

      await expect(
        peerlyResultsService.fetchQuestionResponseRows(JOB_ID, WINDOW, {
          timeoutMs: 180000,
          retry: false,
        }),
      ).rejects.toBeInstanceOf(GatewayTimeoutException)
      expect(mockDownloadHttp.get).not.toHaveBeenCalled()
    })

    it('throws a BadGatewayException when the downloaded file is not a zip', async () => {
      mockReportLink('https://ivr-platform-reports.s3.amazonaws.com/x.csv.zip')
      mockDownloadHttp.get.mockReturnValue(
        of({ data: Buffer.from('not a zip') }),
      )

      await expect(
        peerlyResultsService.fetchQuestionResponseRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'question_responses', outcome: 'failed' },
          value: 1,
        },
        {
          name: 'peerly.report.phase.duration',
          attributes: {
            report: 'question_responses',
            outcome: 'failed',
            phase: 'zip_decode',
          },
          value: expect.any(Number),
        },
      ])
    })

    it('counts an Axios download cap as capped without recording a size', async () => {
      mockReportLink('https://ivr-platform-reports.s3.amazonaws.com/x.csv.zip')
      mockDownloadHttp.get.mockReturnValue(
        throwError(
          () =>
            new AxiosError(
              'maxContentLength size of 104857600 exceeded',
              AxiosError.ERR_BAD_RESPONSE,
            ),
        ),
      )

      await expect(
        peerlyResultsService.fetchQuestionResponseRows(JOB_ID, WINDOW),
      ).rejects.toBeInstanceOf(BadGatewayException)
      expect(await metricPoints()).toEqual([
        {
          name: 'peerly.report.attempts',
          attributes: { report: 'question_responses', outcome: 'capped' },
          value: 1,
        },
      ])
    })
  })
})
