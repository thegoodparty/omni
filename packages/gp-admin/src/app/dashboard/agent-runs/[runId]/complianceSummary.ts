// The artifact is opaque to the API. Staff history accepts archived staged
// artifacts and current `{ outcome, reason }` results. Fields can be absent
// while a run is incomplete or has failed partway through.

export const COMPLIANCE_SETUP_EXPERIMENT = 'compliance_setup'

export const COMPLIANCE_OUTCOMES = ['submitted', 'wait', 'blocked'] as const

export type ComplianceOutcome = (typeof COMPLIANCE_OUTCOMES)[number]

export interface ComplianceSummary {
  stage?: string
  outcome?: ComplianceOutcome
  reason?: string
  domainName?: string
  peerlyStatus?: string
  blockers: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getString(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

function getStringArray(
  record: Record<string, unknown>,
  key: string
): string[] {
  const value = record[key]
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function getOutcome(value: unknown): ComplianceOutcome | undefined {
  return COMPLIANCE_OUTCOMES.find((outcome) => outcome === value)
}

export function parseComplianceSummary(
  artifact: Record<string, unknown>
): ComplianceSummary {
  const domain = isRecord(artifact.domain) ? artifact.domain : undefined
  const tcrSubmission = isRecord(artifact.tcr_submission)
    ? artifact.tcr_submission
    : undefined

  return {
    stage: getString(artifact, 'stage'),
    outcome: getOutcome(artifact.outcome),
    reason: getString(artifact, 'reason'),
    domainName: domain ? getString(domain, 'name') : undefined,
    peerlyStatus: tcrSubmission
      ? getString(tcrSubmission, 'status')
      : undefined,
    blockers: getStringArray(artifact, 'blockers_encountered'),
  }
}
