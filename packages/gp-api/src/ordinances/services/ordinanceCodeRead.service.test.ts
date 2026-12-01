import { beforeEach, describe, expect, it, vi } from 'vitest'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { useTestService } from '@/test-service'
import { OrdinanceCodeReadService } from './ordinanceCodeRead.service'

const service = useTestService()

const ORG = 'test-org-ordinance-read'
const BUCKET = 'gp-agent-artifacts-dev'

const artifact = (runId: string, overrides: Record<string, unknown> = {}) => ({
  schema_version: 1,
  organization_slug: ORG,
  generated_for_run_id: runId,
  generated_at: '2026-07-01T12:00:00Z',
  jurisdiction: {
    state: 'CO',
    place: 'Leadville',
    verified_evidence: 'City site header reads City of Leadville, Colorado',
  },
  code_found: true,
  code_source: {
    host_type: 'municode',
    url: 'https://library.municode.com/co/leadville',
    edition_or_date: null,
    client_id: '12345',
    product_id: '67890',
  },
  confidence: 'high',
  data_quality: 'ok',
  toc: [{ title: 'Business Licenses', number: '6' }],
  code_capture: { saved: false, files: [] },
  ...overrides,
})

const seedOrg = async () =>
  service.prisma.organization.upsert({
    where: { slug: ORG },
    create: { slug: ORG, ownerId: service.user.id },
    update: {},
  })

const record = async (overrides: Record<string, unknown> = {}) =>
  service.prisma.ordinanceCodeRecord.create({
    data: {
      organizationSlug: ORG,
      codeFound: true,
      dataQuality: 'OK',
      confidence: 'HIGH',
      hostType: 'MUNICODE',
      url: 'https://library.municode.com/co/leadville',
      place: 'Leadville',
      state: 'CO',
      verifiedEvidence: 'City site header reads City of Leadville, Colorado',
      verifiedAt: new Date(),
      ...overrides,
    },
  })

const read = () => service.app.get(OrdinanceCodeReadService)

beforeEach(async () => {
  await seedOrg()
})

describe('OrdinanceCodeReadService.readArtifact', () => {
  it('reads a PMF Engine record from its S3 coordinates', async () => {
    const run = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: ORG,
        experimentType: 'find_existing_ordinances',
        status: 'COMPLETED',
      },
    })
    const row = await record({
      artifactBucket: BUCKET,
      artifactKey: `find_existing_ordinances/${run.runId}/artifact.json`,
      experimentRunId: run.runId,
    })
    vi.spyOn(service.app.get(S3Service), 'getFile').mockResolvedValue(
      JSON.stringify(artifact(run.runId)),
    )

    const found = await read().readArtifact(row)

    expect(found?.toc).toEqual([{ title: 'Business Licenses', number: '6' }])
  })

  // A gp-api run keeps the model's output on the run's own row and publishes
  // no S3 object at all, so a reader that only knows the bucket path loses the
  // TOC. The row is the output schema, not the completed artifact: gp-api adds
  // the org, the run id and the timestamp on the way into the product.
  it('reads a gp-api record from its run row, with no S3 coordinates', async () => {
    const {
      organization_slug: _org,
      generated_for_run_id: _run,
      generated_at: _at,
      ...output
    } = artifact('run-from-row')
    const run = await service.prisma.agentRun.create({
      data: {
        agentName: 'find_existing_ordinances',
        organizationSlug: ORG,
        status: 'completed',
        manifest: {},
        shapeHash: 'hash-1',
        input: { organizationSlug: ORG },
        artifact: output,
      },
    })
    const row = await record({ agentRunId: run.id })
    const getFile = vi.spyOn(service.app.get(S3Service), 'getFile')

    const found = await read().readArtifact(row)

    expect(found?.toc).toEqual([{ title: 'Business Licenses', number: '6' }])
    expect(getFile).not.toHaveBeenCalled()
  })
})

describe('OrdinanceCodeReadService.getForOwner', () => {
  it('404s a record belonging to another owner', async () => {
    const other = await service.prisma.user.create({
      data: { clerkId: 'user_other', email: 'other@goodparty.org' },
    })
    await service.prisma.organization.create({
      data: { slug: 'someone-elses-read-org', ownerId: other.id },
    })
    await service.prisma.ordinanceCodeRecord.create({
      data: {
        organizationSlug: 'someone-elses-read-org',
        codeFound: true,
        dataQuality: 'OK',
        confidence: 'HIGH',
        place: 'Leadville',
        state: 'CO',
        verifiedEvidence: 'header',
        verifiedAt: new Date(),
      },
    })

    await expect(
      read().getForOwner(service.user.id, 'someone-elses-read-org'),
    ).rejects.toMatchObject({ status: 404 })
  })
})
