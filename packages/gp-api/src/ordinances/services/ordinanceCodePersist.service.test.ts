import { subHours, subMinutes } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ExperimentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
  OrdinanceHostType,
  Prisma,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import type { FindExistingOrdinancesOutput } from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'
import { OrdinanceCodePersistService } from './ordinanceCodePersist.service'

const service = useTestService()

const ORG = 'test-org-ordinances'

const seedOrg = async (slug = ORG) => {
  await service.prisma.organization.upsert({
    where: { slug },
    create: { slug, ownerId: service.user.id },
    update: {},
  })
}

const seedAgentRun = (overrides: {
  id?: string
  organizationSlug?: string
  createdAt?: Date
}) =>
  service.prisma.agentRun.create({
    data: {
      ...(overrides.id ? { id: overrides.id } : {}),
      agentName: 'find_existing_ordinances',
      organizationSlug: overrides.organizationSlug ?? ORG,
      status: 'running',
      manifest: {},
      shapeHash: 'hash',
      input: { organizationSlug: overrides.organizationSlug ?? ORG },
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    },
  })

// Fixtures mirror real recorded dev runs of find_existing_ordinances.
const municodeArtifact = (
  overrides: Partial<FindExistingOrdinancesOutput> = {},
): FindExistingOrdinancesOutput => ({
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
  toc: [
    { title: 'Business Licenses', number: '6' },
    { title: 'Zoning', number: '17' },
  ],
  code_capture: {
    saved: false,
    files: [],
    note: 'No files could be saved: this run reads the code in place.',
  },
  ...overrides,
})

// found:false but the run still located WHERE ordinances live — the pointer
// url is real data and must persist, not be forced null.
const uncodifiedArtifact = (
  overrides: Partial<FindExistingOrdinancesOutput> = {},
): FindExistingOrdinancesOutput => ({
  schema_version: 1,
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
  overrides: Partial<FindExistingOrdinancesOutput> = {},
): FindExistingOrdinancesOutput => ({
  schema_version: 1,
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
    include: {
      tocEntries: {
        orderBy: { ordinal: Prisma.SortOrder.asc },
        select: { ordinal: true, title: true, number: true },
      },
    },
  })

beforeEach(async () => {
  await seedOrg()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('OrdinanceCodePersistService.onAgentArtifact', () => {
  const write = (
    run: { id: string; organizationSlug: string },
    output: FindExistingOrdinancesOutput,
  ) =>
    persist().onAgentArtifact({ runId: run.id, organizationSlug: ORG }, output)

  it('writes the record and ordered TOC with the agent run as provenance and no S3 pointer', async () => {
    const run = await seedAgentRun({ id: 'agent-run-persist-1' })

    await write(
      run,
      municodeArtifact({
        toc: [
          { title: 'Zoning', number: '17' },
          { title: 'Appendix' },
          { title: 'Business Licenses', number: '6' },
          { title: 'Supplement', number: '17' },
        ],
      }),
    )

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
      artifactBucket: null,
      artifactKey: null,
      agentRunId: run.id,
      experimentRunId: null,
      sourceRunCreatedAt: run.createdAt,
      tocSourceRunId: run.id,
      supersededNote: null,
    })
    expect((await findRecord())?.tocEntries).toEqual([
      { ordinal: 0, title: 'Zoning', number: '17' },
      { ordinal: 1, title: 'Appendix', number: null },
      { ordinal: 2, title: 'Business Licenses', number: '6' },
      { ordinal: 3, title: 'Supplement', number: '17' },
    ])
  })

  it.each([{ toc: undefined }, { toc: [] }])(
    'replaces entries and then clears them for a newer result with %j',
    async (withoutToc) => {
      const first = await seedAgentRun({ createdAt: subHours(new Date(), 2) })
      await write(first, municodeArtifact())

      const replacement = await seedAgentRun({
        createdAt: subHours(new Date(), 1),
      })
      await write(
        replacement,
        municodeArtifact({ toc: [{ title: 'New Chapter' }] }),
      )
      expect(await findRecord()).toMatchObject({
        agentRunId: replacement.id,
        tocSourceRunId: replacement.id,
        tocEntries: [{ ordinal: 0, title: 'New Chapter', number: null }],
      })

      const latest = await seedAgentRun({})
      await write(latest, municodeArtifact(withoutToc))
      expect(await findRecord()).toMatchObject({
        agentRunId: latest.id,
        tocSourceRunId: latest.id,
        tocEntries: [],
      })
    },
  )

  it('rolls back the source update and prior TOC deletion if an entry cannot be written', async () => {
    const first = await seedAgentRun({ createdAt: subHours(new Date(), 1) })
    await write(first, municodeArtifact())
    const before = await findRecord()
    const replacement = await seedAgentRun({})

    await service.prisma.$executeRaw`
      CREATE FUNCTION test_fail_toc_entry() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'TOC entry write failed'; END;
      $$ LANGUAGE plpgsql
    `
    try {
      await service.prisma.$executeRaw`
        CREATE TRIGGER test_fail_toc_entry
        BEFORE INSERT ON ordinance_code_toc_entry
        FOR EACH ROW EXECUTE FUNCTION test_fail_toc_entry()
      `
      await expect(write(replacement, municodeArtifact())).rejects.toThrow(
        'TOC entry write failed',
      )
      expect(await findRecord()).toEqual(before)
    } finally {
      await service.prisma
        .$executeRaw`DROP FUNCTION test_fail_toc_entry() CASCADE`
    }
  })

  it('keeps entries when the run is deleted and cascades them with the record', async () => {
    const run = await seedAgentRun({})
    await write(run, municodeArtifact())
    const { id } = await service.prisma.ordinanceCodeRecord.findUniqueOrThrow({
      where: { organizationSlug: ORG },
    })
    const where = { ordinanceCodeRecordId: id }
    await service.prisma.agentRun.delete({ where: { id: run.id } })

    expect(await findRecord()).toMatchObject({
      agentRunId: null,
      tocSourceRunId: run.id,
    })
    expect(await service.prisma.ordinanceCodeTocEntry.count({ where })).toBe(2)

    await service.prisma.organization.delete({ where: { slug: ORG } })

    expect(await service.prisma.ordinanceCodeTocEntry.count({ where })).toBe(0)
  })

  it('persists an uncodified found:false artifact keeping its pointer url', async () => {
    const run = await seedAgentRun({ id: 'agent-run-persist-uncodified' })

    await write(run, uncodifiedArtifact())

    expect(await findRecord()).toMatchObject({
      codeFound: false,
      dataQuality: OrdinanceDataQuality.UNCODIFIED,
      confidence: OrdinanceConfidence.MEDIUM,
      hostType: OrdinanceHostType.CITY_GOV,
      url: 'https://www.leadville-co.gov/ordinances',
      clientId: null,
      productId: null,
      agentRunId: run.id,
    })
  })

  it('persists a not_found artifact with a null code source', async () => {
    const run = await seedAgentRun({ id: 'agent-run-persist-notfound' })

    await write(run, notFoundArtifact())

    expect(await findRecord()).toMatchObject({
      codeFound: false,
      dataQuality: OrdinanceDataQuality.NOT_FOUND,
      confidence: OrdinanceConfidence.LOW,
      hostType: null,
      url: null,
      editionOrDate: null,
      clientId: null,
      productId: null,
      agentRunId: run.id,
    })
  })

  it.each([null, { host_type: 'municode', url: '' } as const])(
    'refuses a found artifact with invalid code_source %j',
    async (source) => {
      const run = await seedAgentRun({})

      await expect(
        write(run, municodeArtifact({ code_source: source })),
      ).rejects.toThrow(/code_source/)
      expect(await findRecord()).toBeNull()
    },
  )

  it('retains found data when a newer run concludes found:false, noting why', async () => {
    const foundRun = await seedAgentRun({
      id: 'agent-run-found',
      createdAt: new Date('2026-07-01T11:00:00Z'),
    })
    await write(foundRun, municodeArtifact())
    const before = await findRecord()

    const regressRun = await seedAgentRun({
      id: 'agent-run-regress',
      createdAt: new Date('2026-07-02T11:00:00Z'),
    })
    await write(regressRun, uncodifiedArtifact())

    const record = await findRecord()
    expect(record).toMatchObject({
      codeFound: true,
      hostType: OrdinanceHostType.MUNICODE,
      url: 'https://library.municode.com/co/leadville',
      dataQuality: OrdinanceDataQuality.OK,
      agentRunId: foundRun.id,
      tocSourceRunId: foundRun.id,
      tocEntries: before?.tocEntries,
    })
    expect(record?.supersededNote).toContain(regressRun.id)
    expect(record?.supersededNote).toContain('uncodified')
  })

  it('replaying the same run result changes nothing', async () => {
    const run = await seedAgentRun({ id: 'agent-run-replay' })
    await write(run, municodeArtifact())
    const first = await findRecord()

    await write(run, municodeArtifact({ toc: [{ title: 'Replayed Chapter' }] }))

    expect(await findRecord()).toEqual(first)
  })

  it('replaying the superseding found:false run leaves the record unchanged', async () => {
    const foundRun = await seedAgentRun({
      id: 'agent-run-replay-found',
      createdAt: new Date('2026-07-01T11:00:00Z'),
    })
    await write(foundRun, municodeArtifact())

    const regressRun = await seedAgentRun({
      id: 'agent-run-replay-regress',
      createdAt: new Date('2026-07-02T11:00:00Z'),
    })
    await write(regressRun, uncodifiedArtifact())
    const afterFirstReplay = await findRecord()

    await write(regressRun, uncodifiedArtifact())

    expect(await findRecord()).toEqual(afterFirstReplay)
  })

  it('ignores a run older than what the record already reflects', async () => {
    const newerRun = await seedAgentRun({
      id: 'agent-run-newer',
      createdAt: new Date('2026-07-05T11:00:00Z'),
    })
    await write(newerRun, municodeArtifact())
    const before = await findRecord()

    const olderRun = await seedAgentRun({
      id: 'agent-run-older',
      createdAt: new Date('2026-07-01T00:00:00Z'),
    })
    await write(
      olderRun,
      municodeArtifact({
        code_source: {
          host_type: 'ecode360',
          url: 'https://ecode360.com/LE1234',
        },
        toc: [{ title: 'Stale Chapter' }],
      }),
    )

    expect(await findRecord()).toEqual(before)
  })

  it('keeps a previous-release overwrite distinguishable from a projected result', async () => {
    const projected = await seedAgentRun({})
    await write(projected, municodeArtifact())
    const before = await findRecord()
    const oldWorkerRun = await seedAgentRun({ createdAt: projected.createdAt })

    await service.prisma.ordinanceCodeRecord.update({
      where: { organizationSlug: ORG },
      data: { agentRunId: oldWorkerRun.id },
    })
    await write(oldWorkerRun, municodeArtifact({ toc: [] }))

    expect(await findRecord()).toMatchObject({
      agentRunId: oldWorkerRun.id,
      sourceRunCreatedAt: projected.createdAt,
      tocSourceRunId: projected.id,
      tocEntries: before?.tocEntries,
    })
  })

  it('uses provenance written by a previous release to reject a late native result', async () => {
    const pmf = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: ORG,
        experimentType: 'find_existing_ordinances',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-01T00:00:00Z'),
      },
    })
    const before = await service.prisma.ordinanceCodeRecord.create({
      data: {
        organizationSlug: ORG,
        experimentRunId: pmf.runId,
        sourceRunCreatedAt: pmf.createdAt,
        artifactBucket: 'legacy-bucket',
        artifactKey: 'ordinances/legacy.json',
        codeFound: true,
        dataQuality: OrdinanceDataQuality.OK,
        confidence: OrdinanceConfidence.HIGH,
        place: 'Leadville',
        state: 'CO',
        verifiedEvidence: 'Verified the consolidated municipal code.',
        verifiedAt: new Date('2026-07-06T00:00:00Z'),
      },
    })
    expect(before.sourceRunCreatedAt).toEqual(pmf.createdAt)

    const oldWorkerRun = await seedAgentRun({
      createdAt: new Date('2026-07-03T00:00:00Z'),
    })
    await service.prisma.ordinanceCodeRecord.update({
      where: { organizationSlug: ORG },
      data: {
        agentRunId: oldWorkerRun.id,
        experimentRunId: null,
        artifactBucket: null,
        artifactKey: null,
      },
    })
    const lateRun = await seedAgentRun({
      createdAt: new Date('2026-07-02T00:00:00Z'),
    })
    await write(lateRun, municodeArtifact())

    expect(await findRecord()).toMatchObject({
      agentRunId: oldWorkerRun.id,
      experimentRunId: null,
      sourceRunCreatedAt: oldWorkerRun.createdAt,
    })
  })

  it('keeps the historical run ID and start when both producing runs are pruned', async () => {
    const native = await seedAgentRun({
      createdAt: new Date('2026-07-01T00:00:00Z'),
    })
    await write(native, municodeArtifact())
    const pmf = await service.prisma.experimentRun.create({
      data: {
        organizationSlug: ORG,
        experimentType: 'find_existing_ordinances',
        status: ExperimentRunStatus.COMPLETED,
        createdAt: new Date('2026-07-02T00:00:00Z'),
      },
    })
    await service.prisma.ordinanceCodeRecord.update({
      where: { organizationSlug: ORG },
      data: {
        experimentRunId: pmf.runId,
        sourceRunCreatedAt: pmf.createdAt,
      },
    })
    expect(await findRecord()).toMatchObject({
      agentRunId: native.id,
      experimentRunId: pmf.runId,
      sourceRunCreatedAt: pmf.createdAt,
    })

    await service.prisma.experimentRun.delete({ where: { runId: pmf.runId } })
    expect(await findRecord()).toMatchObject({
      agentRunId: native.id,
      experimentRunId: pmf.runId,
      sourceRunCreatedAt: pmf.createdAt,
    })

    await service.prisma.agentRun.delete({ where: { id: native.id } })
    expect(await findRecord()).toMatchObject({
      agentRunId: null,
      experimentRunId: pmf.runId,
      sourceRunCreatedAt: pmf.createdAt,
    })
  })

  it('upgrades a not_found record when a later run finds the code', async () => {
    const firstRun = await seedAgentRun({
      id: 'agent-run-neg',
      createdAt: subHours(new Date(), 2),
    })
    await write(
      firstRun,
      municodeArtifact({
        code_found: false,
        code_source: null,
        data_quality: 'not_found',
        confidence: 'low',
      }),
    )
    expect(await findRecord()).toMatchObject({ codeFound: false })

    const secondRun = await seedAgentRun({ id: 'agent-run-pos' })
    await write(secondRun, municodeArtifact())

    expect(await findRecord()).toMatchObject({
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      agentRunId: secondRun.id,
    })
  })

  it('serializes concurrent results so the newer run always wins', async () => {
    const newerRun = await seedAgentRun({
      id: 'agent-run-conc-new',
      createdAt: subMinutes(new Date(), 5),
    })
    const olderRun = await seedAgentRun({
      id: 'agent-run-conc-old',
      createdAt: subHours(new Date(), 2),
    })

    await Promise.all([
      write(newerRun, municodeArtifact()),
      write(
        olderRun,
        municodeArtifact({
          code_source: {
            host_type: 'city_gov',
            url: 'https://stale.example.gov/old-code',
          },
          toc: [{ title: 'Stale Chapter' }],
        }),
      ),
    ])

    expect(await findRecord()).toMatchObject({
      agentRunId: newerRun.id,
      hostType: OrdinanceHostType.MUNICODE,
      tocSourceRunId: newerRun.id,
      tocEntries: [
        { ordinal: 0, title: 'Business Licenses', number: '6' },
        { ordinal: 1, title: 'Zoning', number: '17' },
      ],
    })
  })

  it('is a no-op on the second call for the same run, so a replay cannot rewrite it', async () => {
    const run = await seedAgentRun({ id: 'agent-run-persist-2' })
    const subject = persist()

    await subject.onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      municodeArtifact(),
    )
    const first = await findRecord()
    await subject.onAgentArtifact(
      { runId: run.id, organizationSlug: ORG },
      municodeArtifact(),
    )

    expect(await findRecord()).toEqual(first)
  })

  it('refuses a run whose org is not the one it was handed', async () => {
    const run = await seedAgentRun({ id: 'agent-run-persist-4' })

    await expect(
      persist().onAgentArtifact(
        { runId: run.id, organizationSlug: 'some-other-org' },
        municodeArtifact(),
      ),
    ).rejects.toThrow(/belongs to org/)
    expect(await findRecord()).toBeNull()
  })
})
