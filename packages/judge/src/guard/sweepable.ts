export type UnsweepableReason =
  | 'missing_at_head'
  | 'not_pairwise'
  | 'not_on_preview'

export interface UnsweepableSuite {
  readonly suite: string
  readonly reason: UnsweepableReason
}

export interface SweepableSplit {
  readonly sweepable: readonly string[]
  readonly unsweepable: readonly UnsweepableSuite[]
}

const RUN_AGENT_PATTERN = /runAgent\(\s*(['"`])([^'"`\s]+)\1/g

export const agentNamesIn = (source: string): readonly string[] => [
  ...new Set([...source.matchAll(RUN_AGENT_PATTERN)].map((m) => m[2] ?? '')),
]

const PREVIEW_LIST_PATTERN = /PREVIEW_AGENTS_ON_GP_API\s*=\s*\[([^\]]*)\]/
const STRING_LITERAL_PATTERN = /(['"`])([^'"`]+)\1/g

export const parsePreviewAgents = (
  deployFileSource: string,
): readonly string[] | undefined => {
  const list = PREVIEW_LIST_PATTERN.exec(deployFileSource)?.[1]
  if (list === undefined) return undefined
  const names = [...list.matchAll(STRING_LITERAL_PATTERN)].map(
    (m) => m[2] ?? '',
  )
  return names.length > 0 ? names : undefined
}

// `previewAgents` undefined skips the preview check: a parse failure must not
// silence every background suite, so it fails open and the CLI warns.
export const unsweepableReasonFor =
  (
    readEvalAtHead: (suite: string) => string | undefined,
    previewAgents?: readonly string[],
  ) =>
  (suite: string): UnsweepableReason | undefined => {
    const source = readEvalAtHead(suite)
    if (source === undefined) return 'missing_at_head'
    if (!source.includes('definePairwiseAgentEvalSuite')) return 'not_pairwise'
    if (previewAgents === undefined) return undefined
    return agentNamesIn(source).some((name) => !previewAgents.includes(name))
      ? 'not_on_preview'
      : undefined
  }

export const splitSweepable = (
  suites: readonly string[],
  reasonFor: (suite: string) => UnsweepableReason | undefined,
): SweepableSplit => {
  const sweepable: string[] = []
  const unsweepable: UnsweepableSuite[] = []
  for (const suite of suites) {
    const reason = reasonFor(suite)
    if (reason === undefined) sweepable.push(suite)
    else unsweepable.push({ suite, reason })
  }
  return { sweepable, unsweepable }
}

const REASON_TEXT: Readonly<Record<UnsweepableReason, string>> = {
  missing_at_head: 'no eval file at the PR head',
  not_pairwise: 'not a pairwise suite',
  not_on_preview:
    "its agent is not in gp-api's registry, so a PR preview cannot run it",
}

export const unsweepableNote = (
  unsweepable: readonly UnsweepableSuite[],
): string =>
  unsweepable.length === 0
    ? ''
    : ` Not run, because the guard cannot run them: ${unsweepable
        .map((s) => `\`${s.suite}\` (${REASON_TEXT[s.reason]})`)
        .join(', ')}.`
