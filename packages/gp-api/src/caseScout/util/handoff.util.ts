import { createHmac } from 'node:crypto'
import {
  CASE_SCOUT_HANDOFF_VERSION,
  CaseScoutHandoffSchema,
  type CaseScoutHandoff,
  type CaseScoutSuite,
} from '@goodparty_org/contracts'
import type { Bundle, Manifest } from '../schemas/caseScoutBucket.schema'
import { WITHHELD_NEEDS_SETUP } from './gate.util'

// The assertion suite each scouted agent's cases go to. An agent with no
// entry has no suite yet: its drafts and needs-setup lines stay in the bucket
// and are not sent.
export const HANDOFF_SUITES: Partial<Record<string, CaseScoutSuite>> = {
  chief_of_staff: 'chief_of_staff_checks',
  campaign_assistant: 'campaign_assistant_checks',
}

// The night's handoff to the Delegate swarm, built from bundle.json and
// nothing else. Only gated fields cross: a draft's turns (or its question),
// condition, statements and caseId, and a needs-setup line that passed the
// gate. failureSummary, list-full and held drafts, removals, the withheld
// placeholder, every source id, drafts for an agent with no suite, and drafts
// written before assertions (no statements) stay in the bucket.
export const buildHandoff = (
  bundle: Bundle,
  environment: CaseScoutHandoff['environment'],
): CaseScoutHandoff =>
  CaseScoutHandoffSchema.parse({
    version: CASE_SCOUT_HANDOFF_VERSION,
    runId: bundle.runId,
    environment,
    cases: bundle.drafts.flatMap(({ agentId, severity, case: drafted }) => {
      const suite = HANDOFF_SUITES[agentId]
      if (suite === undefined || drafted.statements === undefined) return []
      return [
        {
          suite,
          id: drafted.caseId,
          turns:
            drafted.turns ??
            (drafted.question === undefined ? [] : [drafted.question]),
          condition: drafted.condition,
          statements: drafted.statements,
          severity,
        },
      ]
    }),
    needsSetup: bundle.needsSetup.flatMap(({ agentId, severity, what }) => {
      const suite = HANDOFF_SUITES[agentId]
      if (suite === undefined || what === WITHHELD_NEEDS_SETUP) return []
      return [{ suite, what, severity }]
    }),
  })

// A second check behind the gate, on the exact bytes that leave: the night's
// conversation, session and message ids must not appear anywhere in them.
export const namesASourceId = (body: string, manifest: Manifest): boolean =>
  manifest.sessions.some(
    (session) =>
      body.includes(session.conversationId) ||
      body.includes(session.sessionId) ||
      session.messageIds.some((messageId) => body.includes(messageId)),
  )

// Unique per environment and night, so the swarm can drop a redelivery and
// a dev night never collides with the prod night of the same date.
export const handoffWebhookId = (
  environment: CaseScoutHandoff['environment'],
  runId: string,
): string => `case-scout-${environment}-${runId}`

const WEBHOOK_SECRET_PREFIX = 'whsec_'

// Standard Webhooks (standardwebhooks.com): HMAC-SHA256 over
// "<webhook-id>.<webhook-timestamp>.<body>", keyed by the base64 part of a
// whsec_ secret, sent as "v1,<base64 signature>".
export const signStandardWebhook = ({
  webhookId,
  timestamp,
  body,
  secret,
}: {
  webhookId: string
  timestamp: string
  body: string
  secret: string
}): string => {
  const key = secret.startsWith(WEBHOOK_SECRET_PREFIX)
    ? Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), 'base64')
    : Buffer.alloc(0)
  if (key.length === 0) {
    throw new Error(
      'CASE_SCOUT_DELEGATE_WEBHOOK_SECRET is not a whsec_ secret with a key',
    )
  }
  const signature = createHmac('sha256', key)
    .update(`${webhookId}.${timestamp}.${body}`)
    .digest('base64')
  return `v1,${signature}`
}
