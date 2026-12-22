import {
  reviewLimits,
  runSnapshotReview,
  type Reviewer,
  type ReviewDraft,
  type ReviewModel,
  type ReviewResult,
} from '../src/runner'
import type { snapshot } from '../src/snapshot'

type Snapshot = ReturnType<typeof snapshot>
type ReviewUsage = NonNullable<ReviewResult['usage']>
type BatchRecord = ReviewResult & {
  id: number
  paths: string[]
  patchBytes: number
  eligibleLines: number
  maxOutputTokens: number
  maxRepairOutputTokens: number
  candidates?: ReturnType<typeof discoveryBatches>[number]['candidates']
  draft?: ReviewDraft
}

const largeFileLines = 500
const candidatePatterns = [
  [
    /[\w-]+-\[[^\]\r\n]+\]|\b[\w-]+:grid-cols-\d+\b/,
    'arbitrary utility or responsive grid',
  ],
  [/<(?:a|button|input|label|select|textarea)\b/, 'native element'],
  [/\brole=["']alert["']/, 'alert role'],
  [/<IconButton\b|\b(?:variant|disabled|loading)=/, 'control or visual prop'],
] as const

export const discoveryBatches = ({ files, addedLines }: Snapshot) => {
  const linesByPath = new Map<string, Snapshot['addedLines']>()
  for (const [lineId, line] of addedLines) {
    if (!linesByPath.has(line.path)) linesByPath.set(line.path, new Map())
    linesByPath.get(line.path)?.set(lineId, line)
  }

  const large = files.filter(
    ({ path }) => (linesByPath.get(path)?.size ?? 0) > largeFileLines,
  )
  const remaining = files.filter((file) => !large.includes(file))
  const groups = large.map((file) => [file])
  if (remaining.length) groups.push(remaining)

  return groups.map((batchFiles) => {
    const batchLines = new Map(
      batchFiles.flatMap(({ path }) => [...(linesByPath.get(path) ?? [])]),
    )
    const candidates = [...batchLines].flatMap(
      ([lineId, { path, line, source }]) => {
        const hints = candidatePatterns
          .filter(([pattern]) => pattern.test(source))
          .map(([, hint]) => hint)
        return hints.length
          ? [{ lineId, path, line, hint: hints.join('; ') }]
          : []
      },
    )
    return {
      snapshot: { files: batchFiles, addedLines: batchLines },
      candidates,
    }
  })
}

export const runDiscoveryReplay = async (
  batches: ReturnType<typeof discoveryBatches>,
  reviewer: Reviewer,
  model: ReviewModel,
  seeded: boolean,
) => {
  const started = Date.now()
  const abortSignal = AbortSignal.timeout(reviewLimits.timeoutMs)
  const records: BatchRecord[] = []
  for (const [index, batch] of batches.entries()) {
    const share = (limit: number) =>
      Math.floor(limit / batches.length) +
      Number(index < limit % batches.length)
    const maxOutputTokens = share(reviewLimits.outputTokens)
    const maxRepairOutputTokens = share(reviewLimits.repairOutputTokens)
    let draft: ReviewDraft | undefined
    const result = await runSnapshotReview(
      reviewer,
      () => batch.snapshot,
      model,
      {
        abortSignal,
        maxOutputTokens,
        maxRepairOutputTokens,
        candidates: seeded ? batch.candidates : undefined,
        onDraft: (response) => {
          draft = response
        },
      },
    )
    records.push({
      id: index + 1,
      paths: batch.snapshot.files.map(({ path }) => path),
      patchBytes: batch.snapshot.files.reduce(
        (bytes, { patch }) => bytes + Buffer.byteLength(patch),
        0,
      ),
      eligibleLines: batch.snapshot.addedLines.size,
      maxOutputTokens,
      maxRepairOutputTokens,
      ...(seeded && { candidates: batch.candidates }),
      draft,
      ...result,
    })
  }

  const firstFailure = records.find(
    ({ verdict }) => verdict === 'not_evaluated',
  )
  const findings = records.flatMap((record) => record.findings)
  const sumUsage = (key: keyof ReviewUsage) =>
    records.every((record) => record.usage?.[key] !== undefined)
      ? records.reduce((sum, record) => sum + (record.usage?.[key] ?? 0), 0)
      : undefined
  return {
    verdict: firstFailure
      ? ('not_evaluated' as const)
      : reviewer.decide(findings),
    reason: firstFailure?.reason,
    findings,
    filesReviewed: records.reduce(
      (sum, record) => sum + record.filesReviewed,
      0,
    ),
    durationMs: Date.now() - started,
    usage: {
      inputTokens: sumUsage('inputTokens'),
      outputTokens: sumUsage('outputTokens'),
      totalTokens: sumUsage('totalTokens'),
    },
    batches: records.map(({ findings, ...record }) => ({
      ...record,
      resolvedCitations: findings.map(({ path, line, kind }) => ({
        path,
        line,
        kind,
      })),
    })),
  }
}
