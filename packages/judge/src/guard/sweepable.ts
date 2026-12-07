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

const AGENTS_OBJECT_PATTERN = /export const AGENTS\b[^{]*=\s*\{([\s\S]*?)\n\}/
const REGISTRY_KEY_PATTERN = /^ {2}([A-Za-z0-9_]+):/gm

// Every registered agent runs in previews, so the registry's keys are also the
// names a preview can start.
export const parseRegistryAgents = (
  registrySource: string,
): readonly string[] | undefined => {
  const body = AGENTS_OBJECT_PATTERN.exec(registrySource)?.[1]
  if (body === undefined) return undefined
  const names = [...body.matchAll(REGISTRY_KEY_PATTERN)].map((m) => m[1] ?? '')
  return names.length > 0 ? names : undefined
}

export const unsweepableReasonFor =
  (
    readEvalAtHead: (suite: string) => string | undefined,
    registryAgents: readonly string[],
  ) =>
  (suite: string): UnsweepableReason | undefined => {
    const source = readEvalAtHead(suite)
    if (source === undefined) return 'missing_at_head'
    if (!source.includes('definePairwiseAgentEvalSuite')) return 'not_pairwise'
    return agentNamesIn(source).some((name) => !registryAgents.includes(name))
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
