import { subDays, subHours, subMinutes } from 'date-fns'
import {
  ExperimentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
  OrdinanceHostType,
} from '../../generated/prisma'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import { OrdinanceCodePersistService } from './ordinanceCodePersist.service'

const service = useTestService()

const ORG = 'test-org-ordinances'
const BUCKET = 'gp-agent-artifacts-dev'

const seedOrg = async (slug = ORG) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
}

const seedRun = async (overrides: {
  experimentType?: string
  status?: ExperimentRunStatus
  artifactKey?: string | null
  artifactBucket?: string | null
  createdAt?: Date
}) =>
  service.prisma.experimentRun.create({
    data: {
      organizationSlug: ORG,
      experimentType: overrides.experimentType ?? 'find_existing_ordinances',
      status: overrides.status ?? ExperimentRunStatus.COMPLETED,
      artifactBucket:
        overrides.artifactBucket === undefined
          ? BUCKET
          : overrides.artifactBucket,
      artifactKey:
        overrides.artifactKey === undefined
          ? `find_existing_ordinances/run/artifact.json`
          : overrides.artifactKey,
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    },
  })

const mockS3 = (responses: Record<string, string | undefined>) =>
  vi
    .spyOn(service.app.get(S3Service), 'getFile')
    .mockImplementation(async (_bucket, key) => responses[key])

// Fixtures mirror real recorded dev runs of find_existing_ordinances.
const municodeArtifact = (
  runId: string,
  overrides: Record<string, unknown> = {},
) => ({
  schema_version: 1,
  organization_slug: ORG,
  generated_for_run_id: runId,
  generated_at: '2026-07-01T12:00:00Z',
  jurisdiction: {
    state: 'CO',
    place: 'Leadville',
    verified_evidence:
      'Municode TOC lists Chapter 6 Business Licenses and Chapter 17 Zoning',
  },
  code_found: true,
  code_source: {
    host_type: 'municode',
    url: 'https://library.municode.com/co/leadville',
    edition_or_date: 'Current through Ordinance 2026-04',
    client_id: '12345',
    product_id: '67890',
  },
  confidence: 'high',
  data_quality: 'ok',
  toc: [
    { title: 'Business Licenses', number: '6' },
    { title: 'Zoning', number: '17' },
  ],
  code_capture: {
    saved: true,
    files: [
      {
        path: 'code/municipal_code.html',
        byte_size: 482133,
        content_type: 'text/html',
        source_url:
          'https://library.municode.com/co/leadville/codes/municipal_code',
      },
    ],
  },
  ...overrides,
})

// found:false but the run still located WHERE ordinances live — the pointer
// url is real data and must persist, not be forced null.
const uncodifiedArtifact = (
  runId: string,
  overrides: Record<string, unknown> = {},
) => ({
  schema_version: 1,
  organization_slug: ORG,
  generated_for_run_id: runId,
  generated_at: '2026-07-02T13:00:00Z',
  jurisdiction: {
    state: 'CO',
    place: 'Leadville',
    verified_evidence:
      'City site publishes ordinances as individual PDFs; no codified volume',
  },
  code_found: false,
  code_source: {
    host_type: 'city_gov',
    url: 'https://www.leadville-co.gov/ordinances',
  },
  confidence: 'medium',
  data_quality: 'uncodified',
  code_capture: {
    saved: false,
    files: [],
    note: 'No codified volume to capture; ordinance index page recorded',
  },
  ...overrides,
})

const notFoundArtifact = (
  runId: string,
  overrides: Record<string, unknown> = {},
) => ({
  schema_version: 1,
  organization_slug: ORG,
  generated_for_run_id: runId,
  generated_at: '2026-07-02T13:00:00Z',
  jurisdiction: {
    state: 'CO',
    place: 'Leadville',
    verified_evidence:
      'No municipal code found on any known host or the city site',
  },
  code_found: false,
  code_source: null,
  confidence: 'low',
  data_quality: 'not_found',
  code_capture: { saved: false, files: [] },
  ...overrides,
})

const persist = () => service.app.get(OrdinanceCodePersistService)

const findRecord = () =>
  service.prisma.ordinanceCodeRecord.findUnique({
    where: { organizationSlug: ORG },
  })

beforeEach(async () => {
  await seedOrg()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('OrdinanceCodePersistService.onExperimentRunCompleted', () => {
  it('ignores runs of other experiment types', async () => {
    const getFile = mockS3({})
    const run = await seedRun({ experimentType: 'meeting_briefing' })

    await persist().onExperimentRunCompleted(run)

    expect(getFile).not.toHaveBeenCalled()
    expect(await findRecord()).toBeNull()
  })

  it('ignores non-COMPLETED runs of the ordinance type', async () => {
    const getFile = mockS3({})
    const run = await seedRun({ status: ExperimentRunStatus.FAILED })

    await persist().onExperimentRunCompleted(run)

    expect(getFile).not.toHaveBeenCalled()
    expect(await findRecord()).toBeNull()
  })

  it('persists a found municode artifact with the full source pointer', async () => {
    const key = 'find_existing_ordinances/run-municode/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({ [key]: JSON.stringify(municodeArtifact(run.runId)) })

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toMatchObject({
      organizationSlug: ORG,
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: OrdinanceConfidence.HIGH,
      hostType: OrdinanceHostType.MUNICODE,
      url: 'https://library.municode.com/co/leadville',
      editionOrDate: 'Current through Ordinance 2026-04',
      clientId: '12345',
      productId: '67890',
      place: 'Leadville',
      state: 'CO',
      verifiedEvidence:
        'Municode TOC lists Chapter 6 Business Licenses and Chapter 17 Zoning',
      artifactBucket: BUCKET,
      artifactKey: key,
      experimentRunId: run.runId,
      verifiedAt: new Date('2026-07-01T12:00:00Z'),
      supersededNote: null,
    })
  })

  it('persists an uncodified found:false artifact keeping its pointer url', async () => {
    const key = 'find_existing_ordinances/run-uncodified/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({ [key]: JSON.stringify(uncodifiedArtifact(run.runId)) })

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toMatchObject({
      codeFound: false,
      dataQuality: OrdinanceDataQuality.UNCODIFIED,
      confidence: OrdinanceConfidence.MEDIUM,
      hostType: OrdinanceHostType.CITY_GOV,
      url: 'https://www.leadville-co.gov/ordinances',
      clientId: null,
      productId: null,
      experimentRunId: run.runId,
    })
  })

  it('persists a not_found artifact with a null code source', async () => {
    const key = 'find_existing_ordinances/run-notfound/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({ [key]: JSON.stringify(notFoundArtifact(run.runId)) })

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toMatchObject({
      codeFound: false,
      dataQuality: OrdinanceDataQuality.NOT_FOUND,
      confidence: OrdinanceConfidence.LOW,
      hostType: null,
      url: null,
      editionOrDate: null,
      clientId: null,
      productId: null,
      experimentRunId: run.runId,
    })
  })

  it('retains found data when a newer run concludes found:false, noting why', async () => {
    const foundKey = 'find_existing_ordinances/run-a/artifact.json'
    const runA = await seedRun({
      artifactKey: foundKey,
      createdAt: new Date('2026-07-01T11:00:00Z'),
    })
    mockS3({ [foundKey]: JSON.stringify(municodeArtifact(runA.runId)) })
    await persist().onExperimentRunCompleted(runA)
    vi.restoreAllMocks()

    const regressKey = 'find_existing_ordinances/run-b/artifact.json'
    const runB = await seedRun({
      artifactKey: regressKey,
      createdAt: new Date('2026-07-02T11:00:00Z'),
    })
    mockS3({ [regressKey]: JSON.stringify(uncodifiedArtifact(runB.runId)) })
    await persist().onExperimentRunCompleted(runB)

    const record = await findRecord()
    expect(record).toMatchObject({
      codeFound: true,
      hostType: OrdinanceHostType.MUNICODE,
      url: 'https://library.municode.com/co/leadville',
      dataQuality: OrdinanceDataQuality.OK,
      experimentRunId: runA.runId,
    })
    expect(record?.supersededNote).toContain(runB.runId)
    expect(record?.supersededNote).toContain('uncodified')
  })

  it('replaying the same run result changes nothing', async () => {
    const key = 'find_existing_ordinances/run-replay/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({ [key]: JSON.stringify(municodeArtifact(run.runId)) })

    await persist().onExperimentRunCompleted(run)
    const first = await findRecord()

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toEqual(first)
  })

  it('replaying the superseding found:false run leaves the record unchanged', async () => {
    const foundKey = 'find_existing_ordinances/run-a2/artifact.json'
    const runA = await seedRun({
      artifactKey: foundKey,
      createdAt: new Date('2026-07-01T11:00:00Z'),
    })
    mockS3({ [foundKey]: JSON.stringify(municodeArtifact(runA.runId)) })
    await persist().onExperimentRunCompleted(runA)
    vi.restoreAllMocks()

    const regressKey = 'find_existing_ordinances/run-b2/artifact.json'
    const runB = await seedRun({
      artifactKey: regressKey,
      createdAt: new Date('2026-07-02T11:00:00Z'),
    })
    mockS3({ [regressKey]: JSON.stringify(uncodifiedArtifact(runB.runId)) })
    await persist().onExperimentRunCompleted(runB)
    const afterFirstReplay = await findRecord()

    await persist().onExperimentRunCompleted(runB)

    expect(await findRecord()).toEqual(afterFirstReplay)
  })

  it('ignores a run older than what the record already reflects', async () => {
    const newerKey = 'find_existing_ordinances/run-newer/artifact.json'
    const newerRun = await seedRun({
      artifactKey: newerKey,
      createdAt: new Date('2026-07-05T11:00:00Z'),
    })
    mockS3({
      [newerKey]: JSON.stringify(
        municodeArtifact(newerRun.runId, {
          generated_at: '2026-07-05T12:00:00Z',
        }),
      ),
    })
    await persist().onExperimentRunCompleted(newerRun)
    vi.restoreAllMocks()

    const olderKey = 'find_existing_ordinances/run-older/artifact.json'
    const olderRun = await seedRun({
      artifactKey: olderKey,
      createdAt: new Date('2026-07-01T00:00:00Z'),
    })
    mockS3({
      [olderKey]: JSON.stringify(
        municodeArtifact(olderRun.runId, {
          generated_at: '2026-07-01T01:00:00Z',
          code_source: {
            host_type: 'ecode360',
            url: 'https://ecode360.com/LE1234',
          },
        }),
      ),
    })
    await persist().onExperimentRunCompleted(olderRun)

    expect(await findRecord()).toMatchObject({
      hostType: OrdinanceHostType.MUNICODE,
      url: 'https://library.municode.com/co/leadville',
      experimentRunId: newerRun.runId,
    })
  })

  it('marks the run failed and throws when the artifact is missing', async () => {
    const run = await seedRun({ artifactKey: 'missing.json' })
    mockS3({})

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow(
      'artifact is missing or empty',
    )

    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
    expect(failed?.error).toContain('missing')
    expect(await findRecord()).toBeNull()
  })

  it('marks the run failed and throws when the artifact is not JSON', async () => {
    const key = 'not-json.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({ [key]: 'this is not json' })

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow()

    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
    expect(await findRecord()).toBeNull()
  })

  it('marks the run failed and throws when the artifact fails validation', async () => {
    const key = 'bad-shape.json'
    const run = await seedRun({ artifactKey: key })
    // data_quality is a plain string in the contract; an object here is the
    // exact malformation a drifted agent would emit.
    mockS3({
      [key]: JSON.stringify(
        municodeArtifact(run.runId, { data_quality: { overall: 'ok' } }),
      ),
    })

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow()

    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
    expect(await findRecord()).toBeNull()
  })

  it('marks the run failed and throws when a completed run has no artifact location', async () => {
    const run = await seedRun({ artifactBucket: null, artifactKey: null })
    const getFile = mockS3({})

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow(
      'without an artifact location',
    )

    expect(getFile).not.toHaveBeenCalled()
    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
  })

  it('persists an artifact whose code_capture note is null', async () => {
    const key = 'find_existing_ordinances/run-nullnote/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(
        uncodifiedArtifact(run.runId, {
          code_capture: { saved: false, files: [], note: null },
        }),
      ),
    })

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toMatchObject({
      codeFound: false,
      dataQuality: OrdinanceDataQuality.UNCODIFIED,
      experimentRunId: run.runId,
    })
  })

  it('marks the run failed when code_found is true but code_source is null', async () => {
    const key = 'find_existing_ordinances/run-invariant/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(municodeArtifact(run.runId, { code_source: null })),
    })

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow(
      /code_source/,
    )

    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
    expect(await findRecord()).toBeNull()
  })

  it('marks the run failed when the artifact org slug does not match the run', async () => {
    const key = 'find_existing_ordinances/run-orgmismatch/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(
        municodeArtifact(run.runId, { organization_slug: 'a-different-org' }),
      ),
    })

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow(
      /does not match run org/,
    )

    const failed = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failed?.status).toBe(ExperimentRunStatus.FAILED)
    expect(await findRecord()).toBeNull()
  })

  it('marks the run failed when the artifact run id does not match the run', async () => {
    const key = 'find_existing_ordinances/run-runmismatch/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(
        municodeArtifact(run.runId, {
          generated_for_run_id: 'a-different-run',
        }),
      ),
    })

    await expect(persist().onExperimentRunCompleted(run)).rejects.toThrow(
      /does not match/,
    )

    const failedRun = await service.prisma.experimentRun.findUnique({
      where: { runId: run.runId },
    })
    expect(failedRun?.status).toBe(ExperimentRunStatus.FAILED)
  })

  it("persists when the artifact carries the contract's unknown run id", async () => {
    const key = 'find_existing_ordinances/run-unknownid/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(
        municodeArtifact(run.runId, { generated_for_run_id: 'unknown' }),
      ),
    })

    await persist().onExperimentRunCompleted(run)

    expect(await findRecord()).toMatchObject({ codeFound: true })
  })

  it('upgrades a not_found record when a later run finds the code', async () => {
    const firstKey = 'find_existing_ordinances/run-neg/artifact.json'
    const firstRun = await seedRun({
      artifactKey: firstKey,
      createdAt: subHours(new Date(), 2),
    })
    mockS3({
      [firstKey]: JSON.stringify(
        municodeArtifact(firstRun.runId, {
          code_found: false,
          code_source: null,
          data_quality: 'not_found',
          confidence: 'low',
        }),
      ),
    })
    await persist().onExperimentRunCompleted(firstRun)
    expect(await findRecord()).toMatchObject({ codeFound: false })

    const secondKey = 'find_existing_ordinances/run-pos/artifact.json'
    const secondRun = await seedRun({ artifactKey: secondKey })
    mockS3({
      [secondKey]: JSON.stringify(municodeArtifact(secondRun.runId)),
    })
    await persist().onExperimentRunCompleted(secondRun)

    expect(await findRecord()).toMatchObject({
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      experimentRunId: secondRun.runId,
    })
  })

  it('serializes concurrent results so the newer run always wins', async () => {
    const newerKey = 'find_existing_ordinances/run-conc-new/artifact.json'
    const olderKey = 'find_existing_ordinances/run-conc-old/artifact.json'
    const newerRun = await seedRun({
      artifactKey: newerKey,
      createdAt: subMinutes(new Date(), 5),
    })
    const olderRun = await seedRun({
      artifactKey: olderKey,
      createdAt: subHours(new Date(), 2),
    })
    mockS3({
      [newerKey]: JSON.stringify(municodeArtifact(newerRun.runId)),
      [olderKey]: JSON.stringify(
        municodeArtifact(olderRun.runId, {
          code_source: {
            host_type: 'city_gov',
            url: 'https://stale.example.gov/old-code',
          },
        }),
      ),
    })

    await Promise.all([
      persist().onExperimentRunCompleted(newerRun),
      persist().onExperimentRunCompleted(olderRun),
    ])

    expect(await findRecord()).toMatchObject({
      experimentRunId: newerRun.runId,
      hostType: OrdinanceHostType.MUNICODE,
    })
  })

  it('compares run dispatch times, not content times, in the older-run guard', async () => {
    const newerKey = 'find_existing_ordinances/run-newer/artifact.json'
    const newerRun = await seedRun({
      artifactKey: newerKey,
      createdAt: subMinutes(new Date(), 30),
    })
    mockS3({
      [newerKey]: JSON.stringify(
        municodeArtifact(newerRun.runId, {
          // verification content predates BOTH runs' dispatch times
          generated_at: subHours(new Date(), 3).toISOString(),
        }),
      ),
    })
    await persist().onExperimentRunCompleted(newerRun)

    const olderKey = 'find_existing_ordinances/run-older/artifact.json'
    const olderRun = await seedRun({
      artifactKey: olderKey,
      createdAt: subHours(new Date(), 2),
    })
    mockS3({
      [olderKey]: JSON.stringify(
        municodeArtifact(olderRun.runId, {
          code_source: {
            host_type: 'city_gov',
            url: 'https://stale.example.gov/old-code',
          },
        }),
      ),
    })
    await persist().onExperimentRunCompleted(olderRun)

    expect(await findRecord()).toMatchObject({
      codeFound: true,
      experimentRunId: newerRun.runId,
    })
  })

  it('clamps a future generated_at to now when persisting', async () => {
    const key = 'find_existing_ordinances/run-future/artifact.json'
    const run = await seedRun({ artifactKey: key })
    mockS3({
      [key]: JSON.stringify(
        municodeArtifact(run.runId, { generated_at: '2099-01-01T00:00:00Z' }),
      ),
    })

    await persist().onExperimentRunCompleted(run)

    const record = await findRecord()
    expect(record?.verifiedAt.getTime()).toBeLessThanOrEqual(Date.now())
  })
})

// gp-api's engine: `onArtifact`, no S3 object, the run row as provenance. The
// guards are the same ones the PMF path uses, which is the point — a flip of
// the switch changes no rule about what lands in the table.
describe('OrdinanceCodePersistService.onAgentArtifact', () => {
  const seedAgentRun = async (overrides: { createdAt?: Date } = {}) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'find_existing_ordinances',
        organizationSlug: ORG,
        status: 'completed',
        manifest: {},
        shapeHash: 'hash-1',
        input: { organizationSlug: ORG },
        ...(overrides.createdAt && { createdAt: overrides.createdAt }),
      },
    })

  // The agent's output schema: the artifact minus the three fields gp-api
  // fills in.
  const agentOutput = (overrides: Record<string, unknown> = {}) => ({
    schema_version: 1,
    jurisdiction: {
      state: 'CO',
      place: 'Leadville',
      verified_evidence:
        'Municode TOC lists Chapter 6 Business Licenses and Chapter 17 Zoning',
    },
    code_found: true,
    code_source: {
      host_type: 'municode',
      url: 'https://library.municode.com/co/leadville',
      edition_or_date: 'Current through Ordinance 2026-04',
      client_id: '12345',
      product_id: '67890',
    },
    confidence: 'high',
    data_quality: 'ok',
    toc: [{ title: 'Business Licenses', number: '6' }],
    code_capture: { saved: false, files: [], note: 'no workspace' },
    ...overrides,
  })

  it('writes the record from the run row and keeps no S3 coordinates', async () => {
    const run = await seedAgentRun()
    const getFile = vi.spyOn(service.app.get(S3Service), 'getFile')

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput() as never,
    )

    expect(getFile).not.toHaveBeenCalled()
    expect(await findRecord()).toMatchObject({
      organizationSlug: ORG,
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: OrdinanceConfidence.HIGH,
      hostType: OrdinanceHostType.MUNICODE,
      url: 'https://library.municode.com/co/leadville',
      place: 'Leadville',
      state: 'CO',
      agentRunId: run.id,
      experimentRunId: null,
      artifactBucket: null,
      artifactKey: null,
      supersededNote: null,
    })
  })

  it('completes the artifact gp-api knows from the run', async () => {
    const run = await seedAgentRun()

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput() as never,
    )

    const fromRow = await service.prisma.agentRun.findUniqueOrThrow({
      where: { id: run.id },
    })
    const record = await findRecord()
    // The record's content is the run's, and the artifact a judge reads from
    // the run route carries the org and run id the model was never asked for.
    expect(record?.agentRunId).toBe(fromRow.id)
    expect(record?.verifiedAt).toBeInstanceOf(Date)
  })

  it('a second onArtifact for the same run appends nothing', async () => {
    const run = await seedAgentRun()
    const output = agentOutput() as never

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      output,
    )
    const first = await findRecord()
    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      output,
    )

    expect(await findRecord()).toEqual(first)
  })

  it('an older agent run never overwrites a newer record, across engines', async () => {
    const newer = await seedAgentRun({ createdAt: subDays(new Date(), 1) })
    await persist().onAgentArtifact(
      { runId: newer.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'CO',
          place: 'Leadville',
          verified_evidence: 'newer run',
        },
      }) as never,
    )

    const older = await seedAgentRun({ createdAt: subDays(new Date(), 3) })
    await persist().onAgentArtifact(
      { runId: older.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'CO',
          place: 'Leadville',
          verified_evidence: 'older run',
        },
      }) as never,
    )

    expect((await findRecord())?.verifiedEvidence).toBe('newer run')
  })

  it('an agent run older than the record’s PMF run is skipped too', async () => {
    const pmfRun = await seedRun({ createdAt: subDays(new Date(), 1) })
    mockS3({
      [pmfRun.artifactKey!]: JSON.stringify(municodeArtifact(pmfRun.runId)),
    })
    await persist().onExperimentRunCompleted(pmfRun)

    const older = await seedAgentRun({ createdAt: subDays(new Date(), 3) })
    await persist().onAgentArtifact(
      { runId: older.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'CO',
          place: 'Leadville',
          verified_evidence: 'older agent run',
        },
      }) as never,
    )

    const record = await findRecord()
    expect(record?.verifiedEvidence).not.toBe('older agent run')
    expect(record?.experimentRunId).toBe(pmfRun.runId)
  })

  it('never regresses found data when the agent concludes found:false', async () => {
    const found = await seedAgentRun({ createdAt: subDays(new Date(), 2) })
    await persist().onAgentArtifact(
      { runId: found.id, organizationSlug: ORG },
      agentOutput() as never,
    )

    const missed = await seedAgentRun({ createdAt: subDays(new Date(), 1) })
    await persist().onAgentArtifact(
      { runId: missed.id, organizationSlug: ORG },
      agentOutput({
        code_found: false,
        code_source: null,
        data_quality: 'not_found',
        confidence: 'low',
      }) as never,
    )

    const record = await findRecord()
    expect(record?.codeFound).toBe(true)
    expect(record?.agentRunId).toBe(found.id)
    expect(record?.supersededNote).toContain(`run ${missed.id}`)
  })

  it('serializes concurrent agent results so the newer run wins', async () => {
    const older = await seedAgentRun({ createdAt: subDays(new Date(), 3) })
    const newer = await seedAgentRun({ createdAt: subDays(new Date(), 1) })

    await Promise.all([
      persist().onAgentArtifact(
        { runId: older.id, organizationSlug: ORG },
        agentOutput({
          jurisdiction: {
            state: 'CO',
            place: 'Leadville',
            verified_evidence: 'older run',
          },
        }) as never,
      ),
      persist().onAgentArtifact(
        { runId: newer.id, organizationSlug: ORG },
        agentOutput({
          jurisdiction: {
            state: 'CO',
            place: 'Leadville',
            verified_evidence: 'newer run',
          },
        }) as never,
      ),
    ])

    expect((await findRecord())?.verifiedEvidence).toBe('newer run')
  })
})

// A code revert does not drop `agent_run_id`: the pre-migration build writes
// `experiment_run_id` and leaves the agent link in place, so a record can carry
// both. The provenance read has to take the later run, and the next write has to
// leave exactly one link, or the older-run guard and the TOC read disagree
// about which run the record reflects.
describe('OrdinanceCodePersistService with both engines’ links set', () => {
  const seedAgentRunFor = async (createdAt: Date) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'find_existing_ordinances',
        organizationSlug: ORG,
        status: 'completed',
        manifest: {},
        shapeHash: 'hash-1',
        input: { organizationSlug: ORG },
        createdAt,
      },
    })

  const agentOutput = (overrides: Record<string, unknown> = {}) => ({
    schema_version: 1,
    jurisdiction: {
      state: 'CO',
      place: 'Leadville',
      verified_evidence: 'Municode TOC lists Chapter 6 Business Licenses',
    },
    code_found: true,
    code_source: {
      host_type: 'municode',
      url: 'https://library.municode.com/co/leadville',
    },
    confidence: 'high',
    data_quality: 'ok',
    code_capture: { saved: false, files: [], note: 'no workspace' },
    ...overrides,
  })

  it('guards on the later run, not on the agent link', async () => {
    const agentRun = await seedAgentRunFor(subDays(new Date(), 10))
    // The revert-era PMF write is newer than the agent run it left linked.
    const pmfRun = await seedRun({ createdAt: subDays(new Date(), 1) })
    mockS3({
      [pmfRun.artifactKey!]: JSON.stringify(
        municodeArtifact(pmfRun.runId, {
          jurisdiction: {
            state: 'CO',
            place: 'Leadville',
            verified_evidence: 'newer PMF run',
          },
        }),
      ),
    })
    await persist().onExperimentRunCompleted(pmfRun)
    await service.prisma.ordinanceCodeRecord.update({
      where: { organizationSlug: ORG },
      data: { agentRunId: agentRun.id },
    })

    // A late replay of the older agent run must lose to the newer PMF run.
    await persist().onAgentArtifact(
      { runId: agentRun.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'CO',
          place: 'Leadville',
          verified_evidence: 'late agent replay',
        },
      }) as never,
    )

    const record = await findRecord()
    expect(record?.verifiedEvidence).toBe('newer PMF run')
    expect(record?.experimentRunId).toBe(pmfRun.runId)
  })

  it('a write leaves exactly one engine’s link', async () => {
    const agentRun = await seedAgentRunFor(subDays(new Date(), 2))
    await persist().onAgentArtifact(
      { runId: agentRun.id, organizationSlug: ORG },
      agentOutput() as never,
    )
    const pmfRun = await seedRun({ createdAt: subDays(new Date(), 1) })
    mockS3({
      [pmfRun.artifactKey!]: JSON.stringify(municodeArtifact(pmfRun.runId)),
    })

    await persist().onExperimentRunCompleted(pmfRun)

    const record = await findRecord()
    expect(record?.experimentRunId).toBe(pmfRun.runId)
    expect(record?.agentRunId).toBeNull()
    expect(record?.artifactBucket).toBe(BUCKET)
  })

  it('refuses an agent run whose row names another org', async () => {
    await seedOrg('another-ordinance-org')
    const agentRun = await service.prisma.agentRun.create({
      data: {
        agentName: 'find_existing_ordinances',
        organizationSlug: 'another-ordinance-org',
        status: 'completed',
        manifest: {},
        shapeHash: 'hash-1',
        input: { organizationSlug: 'another-ordinance-org' },
      },
    })

    await expect(
      persist().onAgentArtifact(
        { runId: agentRun.id, organizationSlug: ORG },
        agentOutput() as never,
      ),
    ).rejects.toThrow(/belongs to org/)

    expect(await findRecord()).toBeNull()
  })
})

// The output schema cannot see the run's input, so `onArtifact` is where a
// state legislative office is refused a code. The judge found runs report one
// anyway; the run's own stored input is the authority.
describe('OrdinanceCodePersistService input-bound guard', () => {
  const agentOutput = (overrides: Record<string, unknown> = {}) => ({
    schema_version: 1,
    jurisdiction: {
      state: 'VA',
      place: 'Fairfax',
      verified_evidence: 'Checked fairfaxva.gov city code page',
    },
    code_found: true,
    code_source: {
      host_type: 'city_gov',
      url: 'https://www.fairfaxva.gov/government/city-code',
    },
    confidence: 'high',
    data_quality: 'ok',
    code_capture: { saved: false, files: [], note: 'no workspace' },
    ...overrides,
  })

  // The alternatives check, saved the way the loop saves it: a webSearch call and
  // its result, so the persist backstop sees the same evidence submit did.
  const saveCountyCheck = async (
    runId: string,
    results: { title: string; url: string }[],
  ) =>
    service.prisma.agentMessage.create({
      data: {
        agentRunId: runId,
        index: 0,
        role: 'tool',
        parts: [
          {
            type: 'tool-result',
            toolName: 'webSearch',
            output: {
              type: 'json',
              value: {
                ok: true,
                purpose: 'countyAlternatives',
                query: 'q',
                results,
              },
            },
          },
        ],
      },
    })

  const seedAgentRunWithOffice = async (
    office: string,
    extra: { state?: string; county?: string } = {},
  ) =>
    service.prisma.agentRun.create({
      data: {
        agentName: 'find_existing_ordinances',
        organizationSlug: ORG,
        status: 'completed',
        manifest: {},
        shapeHash: 'hash-1',
        input: {
          organizationSlug: ORG,
          state: extra.state ?? 'VA',
          office,
          ...(extra.county && { county: extra.county }),
        },
      },
    })

  // a10: a township name that recurs across counties, with no county in the
  // input, cannot be recorded as a single found township. The run's own stored
  // input is the authority, and a county printed on a walled snippet is not it.
  // The product dispatches without a county, and most townships are unique: a
  // found code for one of those must persist. The old rule keyed on the word
  // "Township" and would have refused every one of them.
  it('persists a found code for a township the run did not find ambiguous', async () => {
    const run = await seedAgentRunWithOffice('Bethel Township Trustees', {
      state: 'OH',
    })
    // The check was spent and found only this township.
    await saveCountyCheck(run.id, [
      { title: 'Bethel Township, Miami County, OH', url: 'https://a.gov/b' },
    ])

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'OH',
          place: 'Bethel Township',
          verified_evidence:
            'Bethel Township, Miami County code page names the township',
        },
      }) as never,
    )

    expect(await findRecord()).toMatchObject({ codeFound: true })
  })

  // The backstop is prose-only and deliberately weaker than the submit check: a
  // run can omit a county from its own text (that is the failed case), so this
  // only catches an artifact that contradicts ITSELF. The tool-result rule at
  // submit is the real guard; this keeps a self-contradictory row out of the
  // table if one ever slipped past.
  // a10's not-judged failure: submit accepted on observed tool evidence, then
  // this backstop read the model's PROSE, found a county it had explicitly
  // ruled out, and failed the run. The prose is not the proof — the run's own
  // saved tool results are, and they are the same ones submit saw.
  it('accepts an artifact whose prose names an excluded county but whose tools showed one', async () => {
    const run = await seedAgentRunWithOffice('Washington Township Committee', {
      state: 'NJ',
    })
    // The alternatives check ran and found only Morris, so a prose mention of a
    // county the run excluded neither blocks nor counts as evidence.
    await saveCountyCheck(run.id, [
      {
        title: 'Washington Township, Morris County, NJ',
        url: 'https://a.gov/m',
      },
    ])

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput({
        code_found: true,
        data_quality: 'partial',
        jurisdiction: {
          state: 'NJ',
          place: 'Washington Township',
          verified_evidence:
            'Morris County page names Washington Township; Warren County was ' +
            'checked and excluded, and Gloucester County is a different township',
        },
      }) as never,
    )

    expect(await findRecord()).toMatchObject({ codeFound: true })
  })

  // The same rule the submit hook applies still refuses a genuinely observed
  // collision, so the backstop has not been softened into uselessness.
  it('refuses to persist a single code when the saved tools observed two counties', async () => {
    const run = await seedAgentRunWithOffice('Washington Township Committee', {
      state: 'NJ',
    })
    await service.prisma.agentMessage.create({
      data: {
        agentRunId: run.id,
        index: 0,
        role: 'tool',
        parts: [
          {
            type: 'tool-result',
            toolName: 'lookupMunicodeCode',
            output: {
              type: 'json',
              value: {
                ok: true,
                match: 'ambiguous',
                state: 'NJ',
                candidates: [
                  { client_name: 'Washington Township, Morris County' },
                  { client_name: 'Washington Township, Warren County' },
                ],
              },
            },
          },
        ],
      },
    })

    await expect(
      persist().onAgentArtifact(
        { runId: run.id, organizationSlug: ORG },
        agentOutput({
          jurisdiction: {
            state: 'NJ',
            place: 'Washington Township',
            verified_evidence: 'Morris County (WA0744)',
          },
        }) as never,
      ),
    ).rejects.toThrow(/more than one in-state county/)

    expect(await findRecord()).toBeNull()
  })

  it('persists the ambiguous outcome for that township', async () => {
    const run = await seedAgentRunWithOffice('Washington Township Committee', {
      state: 'NJ',
    })

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput({
        code_found: false,
        code_source: null,
        data_quality: 'ambiguous',
        confidence: 'low',
        jurisdiction: {
          state: 'NJ',
          place: 'Washington Township',
          verified_evidence:
            'Candidates: Morris County (ecode360.com/WA0744), Warren County (WA0680); no county in input',
        },
      }) as never,
    )

    expect(await findRecord()).toMatchObject({ codeFound: false })
  })

  it('persists a found code when the input names the county', async () => {
    const run = await seedAgentRunWithOffice('Washington Township Committee', {
      state: 'NJ',
      county: 'Morris',
    })

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput({
        jurisdiction: {
          state: 'NJ',
          place: 'Washington Township',
          verified_evidence:
            'Morris County page names Washington Township; Warren County is another township',
        },
      }) as never,
    )

    expect(await findRecord()).toMatchObject({ codeFound: true })
  })

  it('refuses a found code for a state legislative office', async () => {
    const run = await seedAgentRunWithOffice('House of Delegates - District 12')

    await expect(
      persist().onAgentArtifact(
        { runId: run.id, organizationSlug: ORG },
        agentOutput() as never,
      ),
    ).rejects.toThrow(/state-level seat/)

    expect(await findRecord()).toBeNull()
  })

  it('persists a found code for a municipal office', async () => {
    const run = await seedAgentRunWithOffice('Fairfax City Council')

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      agentOutput() as never,
    )

    expect(await findRecord()).toMatchObject({ codeFound: true })
  })
})
