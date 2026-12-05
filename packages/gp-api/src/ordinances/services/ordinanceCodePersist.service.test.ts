import { subHours, subMinutes } from 'date-fns'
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





















})

describe('OrdinanceCodePersistService.onAgentArtifact', () => {
  const AGENT_OUTPUT = {
    schema_version: 1 as const,
    jurisdiction: {
      state: 'MA',
      place: 'Amherst',
      verified_evidence:
        'Read the General Bylaws of the Town of Amherst, effective June 15 2026',
    },
    code_found: true,
    code_source: {
      host_type: 'city_gov' as const,
      url: 'https://www.amherstma.gov/DocumentCenter/View/87221/general-bylaws',
      edition_or_date: 'Effective June 15, 2026',
    },
    confidence: 'high' as const,
    data_quality: 'ok' as const,
    toc: [{ number: 'Article 3', title: 'Town Meetings' }],
    code_capture: { saved: false as const, files: [] as never[], note: null },
  }

  const seedAgentRun = async (id: string) =>
    service.prisma.agentRun.create({
      data: {
        id,
        agentName: 'find_existing_ordinances',
        organizationSlug: ORG,
        status: 'running',
        manifest: {},
        shapeHash: 'hash',
        input: {
          organizationSlug: ORG,
          state: 'MA',
          office: 'Amherst Town Council',
        },
      },
    })

  const readRecord = () =>
    service.prisma.ordinanceCodeRecord.findUnique({
      where: { organizationSlug: ORG },
    })

  beforeEach(() => seedOrg())

  it('writes the record with the agent run as its provenance and no S3 pointer', async () => {
    const run = await seedAgentRun('agent-run-persist-1')

    await persist().onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      AGENT_OUTPUT,
    )

    expect(await readRecord()).toMatchObject({
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: OrdinanceConfidence.HIGH,
      hostType: OrdinanceHostType.CITY_GOV,
      url: 'https://www.amherstma.gov/DocumentCenter/View/87221/general-bylaws',
      editionOrDate: 'Effective June 15, 2026',
      place: 'Amherst',
      state: 'MA',
      artifactBucket: null,
      artifactKey: null,
      agentRunId: run.id,
      experimentRunId: null,
    })
  })

  it('is a no-op on the second call for the same run, so a replay cannot rewrite it', async () => {
    const run = await seedAgentRun('agent-run-persist-2')
    const subject = persist()

    await subject.onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      AGENT_OUTPUT,
    )
    const first = await readRecord()
    await subject.onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      AGENT_OUTPUT,
    )

    expect(await readRecord()).toEqual(first)
  })


  it('refuses a run whose org is not the one it was handed', async () => {
    const run = await seedAgentRun('agent-run-persist-4')

    await expect(
      persist().onAgentArtifact(
        { runId: run.id, organizationSlug: 'some-other-org' },
        AGENT_OUTPUT,
      ),
    ).rejects.toThrow(/belongs to org/)
    expect(await readRecord()).toBeNull()
  })
})
