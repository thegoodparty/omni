import { parseISO } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentRunStatus,
  ExperimentRunStatus,
  OrdinanceConfidence,
  OrdinanceDataQuality,
  OrdinanceHostType,
  Prisma,
} from '@/generated/prisma'
import { useTestService } from '@/test-service'
import type { FindExistingOrdinancesOutput } from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'
import { MUNICIPAL_CODE_TOC_MARKER } from '../ordinances.constants'
import { lockOrdinanceCode } from '../services/ordinanceCodeRecord.util'
import { runOrdinanceTocBackfillCli } from './ordinanceTocBackfill.cli'
import { runOrdinanceTocBackfill } from './ordinanceTocBackfill'

const service = useTestService()
const ORG = 'toc-backfill-fixture'
const AGENT = 'find_existing_ordinances'
const LEGACY_ID = 'legacy-fixture'
const LEGACY_POINTER = {
  artifactBucket: 'fixture-bucket',
  artifactKey: `${AGENT}/${LEGACY_ID}/artifact.json`,
}
const SOURCE = {
  schema_version: 1,
  jurisdiction: {
    place: 'Fixture City',
    state: 'CO',
    verified_evidence: 'Fixture municipal code',
  },
  code_found: true,
  code_source: { host_type: 'municode', url: 'https://code.example.test' },
  confidence: 'high',
  data_quality: 'ok',
  code_capture: { saved: false, files: [] },
} satisfies FindExistingOrdinancesOutput
const LEGACY_ARTIFACT = {
  ...SOURCE,
  organization_slug: ORG,
  generated_for_run_id: LEGACY_ID,
  generated_at: '2026-12-01T00:00:00Z',
}
const STALE_ENTRY = { ordinal: 0, title: 'Stale chapter', number: null }
const NATIVE_ENTRY = { ordinal: 0, title: 'Native chapter', number: null }
const NATIVE_ARTIFACT = { ...SOURCE, toc: [{ title: NATIVE_ENTRY.title }] }

type ReadObject = Parameters<typeof runOrdinanceTocBackfill>[1]

const seedOrg = (slug: string) =>
  service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })

const seedRecord = (
  data: Partial<Prisma.OrdinanceCodeRecordUncheckedCreateInput> = {},
) =>
  service.prisma.ordinanceCodeRecord.create({
    data: {
      organizationSlug: ORG,
      codeFound: true,
      dataQuality: OrdinanceDataQuality.OK,
      confidence: OrdinanceConfidence.HIGH,
      hostType: OrdinanceHostType.MUNICODE,
      url: SOURCE.code_source.url,
      place: SOURCE.jurisdiction.place,
      state: SOURCE.jurisdiction.state,
      verifiedEvidence: SOURCE.jurisdiction.verified_evidence,
      verifiedAt: parseISO(LEGACY_ARTIFACT.generated_at),
      ...data,
    },
  })

const seedNativeRun = (inputOwner = ORG) =>
  service.prisma.agentRun.create({
    data: {
      organizationSlug: ORG,
      agentName: AGENT,
      input: { organizationSlug: inputOwner },
      artifact: NATIVE_ARTIFACT,
      status: AgentRunStatus.completed,
      manifest: {},
      shapeHash: 'fixture',
    },
  })

const findRecord = () =>
  service.prisma.ordinanceCodeRecord.findUniqueOrThrow({
    where: { organizationSlug: ORG },
    include: {
      tocEntries: {
        orderBy: { ordinal: Prisma.SortOrder.asc },
        select: { ordinal: true, title: true, number: true },
      },
    },
  })

const findMarker = () =>
  service.prisma.deployBackfill.findUnique({
    where: { name: MUNICIPAL_CODE_TOC_MARKER },
  })

beforeEach(async () => {
  await seedOrg(ORG)
})

describe('ordinance TOC reconciliation', () => {
  it('recovers a pruned legacy source by key and replaces a stale stamped TOC in artifact order', async () => {
    const run = await service.prisma.experimentRun.create({
      data: {
        runId: LEGACY_ID,
        experimentType: AGENT,
        organizationSlug: ORG,
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await seedRecord({
      ...LEGACY_POINTER,
      experimentRunId: run.runId,
      tocSourceRunId: run.runId,
      tocEntries: { create: STALE_ENTRY },
    })
    await service.prisma.experimentRun.delete({ where: { runId: run.runId } })
    const readObject = vi.fn<ReadObject>().mockResolvedValue(
      JSON.stringify({
        ...LEGACY_ARTIFACT,
        toc: [
          { title: 'Zoning', number: '17' },
          { title: 'Appendix' },
          { title: 'Licenses', number: '6' },
          { title: 'Supplement', number: '17' },
        ],
      }),
    )
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(true)
    expect(readObject).toHaveBeenCalledExactlyOnceWith(
      LEGACY_POINTER.artifactBucket,
      LEGACY_POINTER.artifactKey,
    )
    const projected = await findRecord()
    expect(projected).toMatchObject({
      ...LEGACY_POINTER,
      experimentRunId: null,
      tocSourceRunId: LEGACY_ID,
      tocEntries: [
        { ordinal: 0, title: 'Zoning', number: '17' },
        { ordinal: 1, title: 'Appendix', number: null },
        { ordinal: 2, title: 'Licenses', number: '6' },
        { ordinal: 3, title: 'Supplement', number: '17' },
      ],
    })
    const marker = await findMarker()
    expect(marker).not.toBeNull()

    readObject.mockClear()
    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(true)
    expect(readObject).not.toHaveBeenCalled()
    expect(await findRecord()).toEqual(projected)
    expect(await findMarker()).toEqual(marker)
  })

  it.each([
    {
      name: 'missing object',
      raw: undefined,
      status: 'missing_artifact',
    },
    { name: 'malformed JSON', raw: '{', status: 'invalid_artifact' },
    { name: 'invalid schema', raw: '{}', status: 'invalid_artifact' },
    {
      name: 'wrong run',
      raw: JSON.stringify({
        ...LEGACY_ARTIFACT,
        generated_for_run_id: 'other',
      }),
      status: 'source_mismatch',
    },
    {
      name: 'wrong organization',
      raw: JSON.stringify({ ...LEGACY_ARTIFACT, organization_slug: 'other' }),
      status: 'source_mismatch',
    },
    {
      name: 'different source fields',
      raw: JSON.stringify({ ...LEGACY_ARTIFACT, confidence: 'low' }),
      status: 'source_mismatch',
    },
  ])('does not mark parity for a legacy $name', async ({ raw, status }) => {
    await seedRecord({
      ...LEGACY_POINTER,
      tocSourceRunId: LEGACY_ID,
      tocEntries: { create: STALE_ENTRY },
    })
    const before = await findRecord()
    const readObject = vi.fn<ReadObject>().mockResolvedValue(raw)
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`"${status}":1`))
    expect(await findMarker()).toBeNull()
    expect(await findRecord()).toEqual(before)
  })

  it('rejects a canonical legacy key that disagrees with the linked run before reading S3', async () => {
    const run = await service.prisma.experimentRun.create({
      data: {
        runId: 'other-legacy-run',
        experimentType: AGENT,
        organizationSlug: ORG,
        status: ExperimentRunStatus.COMPLETED,
      },
    })
    await seedRecord({ ...LEGACY_POINTER, experimentRunId: run.runId })
    const readObject = vi.fn<ReadObject>()
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(false)
    expect(readObject).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('"source_mismatch":1'),
    )
    expect(await findMarker()).toBeNull()
  })

  it('resolves a native run and allows an empty pointerless record', async () => {
    const run = await seedNativeRun()
    await seedRecord({ agentRunId: run.id })
    const pointerlessOrg = 'pointerless-fixture'
    await seedOrg(pointerlessOrg)
    await seedRecord({ organizationSlug: pointerlessOrg })
    const readObject = vi.fn<ReadObject>()
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(true)
    expect(readObject).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('"pointerless_no_toc":1'),
    )
    expect(await findRecord()).toMatchObject({
      agentRunId: run.id,
      tocSourceRunId: run.id,
      tocEntries: [NATIVE_ENTRY],
    })
    expect(await findMarker()).not.toBeNull()
  })

  it('does not treat a native stamp as proof when the run input names a different owner', async () => {
    const run = await seedNativeRun('different-owner')
    await seedRecord({ agentRunId: run.id, tocSourceRunId: run.id })
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, vi.fn<ReadObject>(), log),
    ).resolves.toBe(false)
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('"source_mismatch":1'),
    )
    expect(await findMarker()).toBeNull()
  })

  it('preserves a proven native TOC when the run is pruned after the snapshot', async () => {
    const run = await seedNativeRun()
    await seedRecord({
      agentRunId: run.id,
      tocSourceRunId: run.id,
      tocEntries: { create: NATIVE_ENTRY },
    })
    const locked = Promise.withResolvers<void>()
    const prune = service.prisma.$transaction(async (tx) => {
      await lockOrdinanceCode(tx, ORG)
      locked.resolve()
      // Wait for the reconciler at the write fence, after it saw the run.
      await vi.waitFor(
        async () => {
          const [result] = await tx.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS (
              SELECT FROM pg_locks
              WHERE locktype = 'advisory' AND NOT granted
                AND pg_backend_pid() = ANY (pg_blocking_pids(pid))
            ) AS waiting
          `
          expect(result?.waiting).toBe(true)
        },
        { timeout: 3_000 },
      )
      await tx.agentRun.delete({ where: { id: run.id } })
    })
    const reconcile = Promise.race([locked.promise, prune]).then(() =>
      runOrdinanceTocBackfill(service.prisma, vi.fn<ReadObject>(), vi.fn()),
    )

    await expect(Promise.all([prune, reconcile])).resolves.toEqual([
      undefined,
      true,
    ])
    expect(await findRecord()).toMatchObject({
      agentRunId: null,
      tocSourceRunId: run.id,
      sourceRunCreatedAt: run.createdAt,
      tocEntries: [NATIVE_ENTRY],
    })
    expect(await findMarker()).not.toBeNull()
  })

  it('checks for unverified records again before stamping and retries without rewriting parity', async () => {
    await seedRecord({ ...LEGACY_POINTER, tocEntries: { create: STALE_ENTRY } })
    const lateOrg = 'created-after-scan'
    await seedOrg(lateOrg)
    const raw = JSON.stringify(LEGACY_ARTIFACT)
    const readObject = vi.fn<ReadObject>().mockResolvedValue(raw)
    readObject.mockImplementationOnce(async () => {
      await seedRecord({ organizationSlug: lateOrg })
      return raw
    })
    const log = vi.fn<(message: string) => void>()

    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(false)
    expect(await findMarker()).toBeNull()
    const projected = await findRecord()
    expect(projected).toMatchObject({
      tocSourceRunId: LEGACY_ID,
      tocEntries: [],
    })

    await service.prisma.organization.delete({ where: { slug: lateOrg } })
    await expect(
      runOrdinanceTocBackfill(service.prisma, readObject, log),
    ).resolves.toBe(true)
    expect(await findRecord()).toEqual(projected)
    expect(await findMarker()).not.toBeNull()
  })
})

it('returns CLI status 20 without a marker, 1 for unresolved parity, and 0 once reconciled', async () => {
  const record = await seedRecord({
    tocSourceRunId: 'pruned-native-run',
    tocEntries: { create: STALE_ENTRY },
  })
  const output = { info: vi.fn(), error: vi.fn() }
  const cli = (mode: string) =>
    runOrdinanceTocBackfillCli(mode, process.env, output)

  await expect(cli('status')).resolves.toBe(20)
  await expect(cli('reconcile')).resolves.toBe(1)
  expect(output.info).toHaveBeenCalledWith(
    expect.stringContaining('"ambiguous_pruned_projection":1'),
  )
  expect(await findMarker()).toBeNull()
  expect(await findRecord()).toMatchObject({
    tocSourceRunId: record.tocSourceRunId,
    tocEntries: [STALE_ENTRY],
  })

  await service.prisma.ordinanceCodeTocEntry.deleteMany({
    where: { ordinanceCodeRecordId: record.id },
  })
  await expect(cli('reconcile')).resolves.toBe(0)
  await expect(cli('status')).resolves.toBe(0)
  expect(await findMarker()).not.toBeNull()
})
