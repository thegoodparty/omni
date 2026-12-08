import { isDeepStrictEqual } from 'node:util'
import pMap from 'p-map'
import { Prisma, PrismaClient } from '@/generated/prisma'
import {
  FindExistingOrdinancesInputSchema,
  FindExistingOrdinancesOutputSchema,
} from '../findExistingOrdinancesAgent/findExistingOrdinances.schema'
import { MUNICIPAL_CODE_TOC_MARKER } from '../ordinances.constants'
import { OrdinanceArtifactSchema } from '../schemas/ordinanceArtifact.schema'
import {
  lockOrdinanceCode,
  ordinanceCodeArtifactFields,
} from '../services/ordinanceCodeRecord.util'

const AGENT_NAME = 'find_existing_ordinances'
const NativeOwnerSchema = FindExistingOrdinancesInputSchema.pick({
  organizationSlug: true,
})
const legacyKey = /^find_existing_ordinances\/([a-zA-Z0-9_-]+)\/artifact\.json$/
const recordSelect = {
  id: true,
  organizationSlug: true,
  agentRunId: true,
  experimentRunId: true,
  sourceRunCreatedAt: true,
  artifactBucket: true,
  artifactKey: true,
  codeFound: true,
  dataQuality: true,
  confidence: true,
  hostType: true,
  url: true,
  editionOrDate: true,
  clientId: true,
  productId: true,
  place: true,
  state: true,
  verifiedEvidence: true,
  verifiedAt: true,
  tocSourceRunId: true,
} satisfies Prisma.OrdinanceCodeRecordSelect

const nativeRunSelect = {
  agentName: true,
  organizationSlug: true,
  input: true,
  createdAt: true,
  artifact: true,
} satisfies Prisma.AgentRunSelect

type NativeRun = Prisma.AgentRunGetPayload<{ select: typeof nativeRunSelect }>

type RecordSource = Prisma.OrdinanceCodeRecordGetPayload<{
  select: typeof recordSelect
}>

type ReadObject = (bucket: string, key: string) => Promise<string | undefined>

type SourceFailure =
  | 'missing_source'
  | 'missing_artifact'
  | 'unreadable_artifact'
  | 'invalid_artifact'
  | 'source_mismatch'

type Toc = Array<{ ordinal: number; title: string; number: string | null }>

type ExpectedProjection = { runId: string; entries: Toc }

const matchesRecord = (
  record: RecordSource,
  artifact: Parameters<typeof ordinanceCodeArtifactFields>[0],
): boolean => {
  const {
    codeFound,
    dataQuality,
    confidence,
    hostType,
    url,
    editionOrDate,
    clientId,
    productId,
    place,
    state,
    verifiedEvidence,
  } = record
  return isDeepStrictEqual(
    {
      codeFound,
      dataQuality,
      confidence,
      hostType,
      url,
      editionOrDate,
      clientId,
      productId,
      place,
      state,
      verifiedEvidence,
    },
    ordinanceCodeArtifactFields(artifact),
  )
}

const expectedEntries = (
  toc: Array<{ title: string; number?: string }> = [],
): Toc =>
  toc.map(({ title, number }, ordinal) => ({
    ordinal,
    title,
    number: number ?? null,
  }))

const loadProjection = async (
  record: RecordSource,
  run: NativeRun | null,
  readObject: ReadObject,
): Promise<ExpectedProjection | SourceFailure | 'no_source'> => {
  const { artifactBucket, artifactKey, agentRunId, experimentRunId } = record
  if (artifactBucket !== null || artifactKey !== null) {
    if (!artifactBucket || !artifactKey) return 'missing_source'
    const runId = legacyKey.exec(artifactKey)?.[1]
    if (
      !runId ||
      runId === 'unknown' ||
      agentRunId !== null ||
      (experimentRunId !== null && experimentRunId !== runId)
    ) {
      return 'source_mismatch'
    }
    let raw: string | undefined
    try {
      raw = await readObject(artifactBucket, artifactKey)
    } catch {
      return 'unreadable_artifact'
    }
    if (raw === undefined) return 'missing_artifact'
    const parsed = (() => {
      try {
        return OrdinanceArtifactSchema.safeParse(JSON.parse(raw))
      } catch {
        return null
      }
    })()
    if (!parsed?.success) return 'invalid_artifact'
    const artifact = parsed.data
    if (
      artifact.organization_slug !== record.organizationSlug ||
      artifact.generated_for_run_id !== runId ||
      !matchesRecord(record, artifact)
    ) {
      return 'source_mismatch'
    }
    return { runId, entries: expectedEntries(artifact.toc) }
  }

  if (experimentRunId !== null) return 'missing_source'
  if (!agentRunId) return 'no_source'
  if (!run) return 'missing_artifact'
  const input = NativeOwnerSchema.safeParse(run.input)
  if (
    run.agentName !== AGENT_NAME ||
    run.organizationSlug !== record.organizationSlug ||
    !input.success ||
    input.data.organizationSlug !== record.organizationSlug ||
    (record.sourceRunCreatedAt !== null &&
      !isDeepStrictEqual(run.createdAt, record.sourceRunCreatedAt))
  ) {
    return 'source_mismatch'
  }
  if (run.artifact === null) return 'missing_artifact'
  const artifact = FindExistingOrdinancesOutputSchema.safeParse(run.artifact)
  if (!artifact.success) return 'invalid_artifact'
  if (!matchesRecord(record, artifact.data)) return 'source_mismatch'
  return { runId: agentRunId, entries: expectedEntries(artifact.data.toc) }
}

const readEntries = (
  tx: Prisma.TransactionClient,
  ordinanceCodeRecordId: string,
) =>
  tx.ordinanceCodeTocEntry.findMany({
    where: { ordinanceCodeRecordId },
    orderBy: { ordinal: Prisma.SortOrder.asc },
    select: { ordinal: true, title: true, number: true },
  })

const reconcileRecord = async (
  prisma: PrismaClient,
  id: string,
  readObject: ReadObject,
) => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const where = { id }
    const snapshot = await prisma.$transaction(
      (tx) =>
        tx.ordinanceCodeRecord.findUnique({
          where,
          select: { ...recordSelect, agentRun: { select: nativeRunSelect } },
        }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )
    if (!snapshot) return { status: 'deleted' } as const
    const { agentRun, ...record } = snapshot
    const expected = await loadProjection(record, agentRun, readObject)
    const outcome = await prisma.$transaction(async (tx) => {
      await lockOrdinanceCode(tx, record.organizationSlug)
      // The row lock also fences organization deletion and FK nulling, which
      // do not take the sourcing writer's advisory lock.
      const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM ordinance_code_record WHERE id = ${id} FOR UPDATE
      `
      if (!locked) return { status: 'deleted' } as const
      const current = await tx.ordinanceCodeRecord.findUniqueOrThrow({
        where,
        select: recordSelect,
      })
      const prunedSinceRead =
        typeof expected !== 'string' &&
        record.agentRunId === expected.runId &&
        record.tocSourceRunId === expected.runId &&
        isDeepStrictEqual({ ...record, agentRunId: null }, current)
      if (!prunedSinceRead && !isDeepStrictEqual(record, current))
        return { status: 'changed' } as const
      // With no source, a nonempty stamp might be stale from a pre-writer overwrite.
      if (expected === 'no_source') {
        return {
          status: (await readEntries(tx, id)).length
            ? 'ambiguous_pruned_projection'
            : 'pointerless_no_toc',
        } as const
      }
      if (typeof expected === 'string') return { status: expected }
      const entriesMatch = isDeepStrictEqual(
        await readEntries(tx, id),
        expected.entries,
      )
      const written = !entriesMatch || current.tocSourceRunId !== expected.runId
      if (written) {
        if (!entriesMatch) {
          await tx.ordinanceCodeTocEntry.deleteMany({
            where: { ordinanceCodeRecordId: id },
          })
          if (expected.entries.length) {
            await tx.ordinanceCodeTocEntry.createMany({
              data: expected.entries.map((entry) => ({
                ordinanceCodeRecordId: id,
                ...entry,
              })),
            })
          }
          if (!isDeepStrictEqual(await readEntries(tx, id), expected.entries)) {
            throw new Error('ordinance_toc_parity_failure')
          }
        }
        await tx.ordinanceCodeRecord.update({
          where,
          data: { tocSourceRunId: expected.runId },
          select: { id: true },
        })
      }
      return {
        status: 'resolved',
        runId: expected.runId,
        artifactBucket: record.artifactBucket,
        artifactKey: record.artifactKey,
        sourceRunCreatedAt: record.sourceRunCreatedAt,
        empty: expected.entries.length === 0,
        written,
      } as const
    })
    if (outcome.status !== 'changed') return outcome
  }
  return { status: 'source_churn' } as const
}

export const isOrdinanceTocBackfillComplete = async (prisma: PrismaClient) =>
  (await prisma.deployBackfill.findUnique({
    where: { name: MUNICIPAL_CODE_TOC_MARKER },
  })) !== null

export const runOrdinanceTocBackfill = async (
  prisma: PrismaClient,
  readObject: ReadObject,
  log: (message: string) => void,
): Promise<boolean> => {
  const where = { name: MUNICIPAL_CODE_TOC_MARKER }
  if (await isOrdinanceTocBackfillComplete(prisma)) {
    log('ordinance_toc_already_complete')
    return true
  }
  const records = await prisma.ordinanceCodeRecord.findMany({
    select: { id: true },
  })
  const outcomes = await pMap(
    records,
    async ({ id }) => ({
      id,
      ...(await reconcileRecord(prisma, id, readObject)),
    }),
    { concurrency: 4, stopOnError: false },
  )
  const counts: Record<string, number> = {}
  const pointerless = new Set<string>()
  const resolved = new Map(
    outcomes.flatMap((outcome) => {
      const key =
        outcome.status === 'resolved'
          ? `${outcome.artifactBucket === null ? 'native' : 'legacy'}_resolved_${outcome.empty ? 'empty' : 'nonempty'}`
          : outcome.status
      counts[key] = (counts[key] ?? 0) + 1
      if (outcome.status === 'pointerless_no_toc') pointerless.add(outcome.id)
      if (outcome.status !== 'resolved') return []
      if (outcome.written) counts.written = (counts.written ?? 0) + 1
      return [[outcome.id, outcome]] as const
    }),
  )
  const complete = await prisma.$transaction(
    async (tx) => {
      const current = await tx.ordinanceCodeRecord.findMany({
        select: {
          id: true,
          agentRunId: true,
          experimentRunId: true,
          tocSourceRunId: true,
          sourceRunCreatedAt: true,
          artifactBucket: true,
          artifactKey: true,
          tocEntries: { take: 1, select: { ordinal: true } },
        },
      })
      const failed = new Set(
        outcomes
          .filter(
            ({ status }) =>
              status !== 'resolved' &&
              status !== 'deleted' &&
              status !== 'pointerless_no_toc',
          )
          .map(({ id }) => id),
      )
      counts.incomplete = current.filter((row) => {
        if (failed.has(row.id)) return true
        if (
          pointerless.has(row.id) &&
          row.agentRunId === null &&
          row.experimentRunId === null &&
          row.artifactBucket === null &&
          row.artifactKey === null &&
          row.tocEntries.length === 0
        ) {
          return false
        }
        if (!row.tocSourceRunId) return true
        const checked = resolved.get(row.id)
        if (
          checked?.runId === row.tocSourceRunId &&
          (row.agentRunId === null || checked.runId === row.agentRunId) &&
          checked.artifactBucket === row.artifactBucket &&
          checked.artifactKey === row.artifactKey &&
          isDeepStrictEqual(checked.sourceRunCreatedAt, row.sourceRunCreatedAt)
        ) {
          return false
        }
        // Only the proven serving writer can have created or replaced a
        // record after the scan; it stamps the new native result atomically.
        return (
          row.agentRunId !== row.tocSourceRunId ||
          row.experimentRunId !== null ||
          row.artifactBucket !== null ||
          row.artifactKey !== null
        )
      }).length
      if (counts.incomplete > 0) return false
      await tx.deployBackfill.upsert({ where, create: where, update: {} })
      return true
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
  log(JSON.stringify({ scanned: records.length, ...counts }))
  return complete
}
