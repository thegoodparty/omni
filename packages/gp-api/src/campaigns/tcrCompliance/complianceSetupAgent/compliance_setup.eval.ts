import { defineExpectedResultEvalSuite } from '@goodparty_org/judge'
import type { ModelMessage } from 'ai'
import { z } from 'zod'
import { AgentModels } from '@/agents/agentModels'
import { FINISH_INSTRUCTIONS, runAgentLoop } from '@/agents/aiSdkLoop'
import type { AgentTool } from '@/agents/tools/tool'
import {
  COMPLIANCE_SETUP_MODEL,
  COMPLIANCE_SETUP_PROMPT,
} from './complianceSetup.prompt'
import {
  type ComplianceSetupInput,
  ComplianceSetupOutputSchema,
} from './complianceSetup.schema'
import { complianceSetupToolDefinitions } from './complianceSetup.toolDefinitions'

// compliance_setup buys domains and submits to Peerly, so a real run spends
// real money and this suite can never make one. The tool names, input schemas
// and descriptions are the real ones the agent registers
// (`complianceSetupToolDefinitions`); only `execute` is fake, and it answers
// from the case's fixture. Everything else is real: the prompt, the model and
// the AI SDK loop. No MCP, no gp-api route, no database, no Clerk, no
// registrar, no Vercel, no Peerly.
//
// A case is graded on its tool trace and its artifact together, so a run that
// reaches the right outcome for the wrong reason is red: buying a second
// domain, submitting for a site this run never saw live, resubmitting an
// existing registration, or acting on a staff hold.
//
// `npm run eval -w packages/gp-api -- compliance_setup.eval.ts` needs
// ANTHROPIC_API_KEY. Every judge below is deterministic, so no JUDGE_MODEL.

const ATTEMPT_ABORT_MS = 150_000
// A real run's budget is 120 steps and 5 nudges (agents.service.ts). This is
// tighter on purpose: every step is a paid model call, and a case that needs
// more than two dozen steps to act on one deterministic tool answer is not
// measuring the contract, it is wandering.
const MAX_STEPS = 24
const MAX_NUDGES = 5
const API_KEY_VARIABLE = 'ANTHROPIC_API_KEY'

type WaitReason = 'dns_propagation' | 'vercel_verification' | 'transient'

type BlockedReason =
  | 'unexpected_state'
  | 'budget_exceeded'
  | 'domain_purchase_rejected'
  | 'profile_incomplete'
  | 'website_verification_failed'
  | 'filing_review_hold'
  | 'peerly_rejection'

// The union every real tool answers with, so the model reads `status` and
// branches on it instead of catching a thrown error.
type ToolResult =
  | { status: 'ok'; data: unknown }
  | { status: 'conflict'; detail: string }
  | { status: 'wait'; reason: WaitReason; detail: string }
  | { status: 'blocked'; reason: BlockedReason; detail: string }

// The durable state the read tools serve, in the fields the agent branches on.
// The writes advance it the way gp-api would, so a reread after a purchase or a
// publish sees the new state rather than the stale fixture.
type DurableState = {
  stage: string
  domain: { name: string; status: string } | null
  websiteStatus: 'published' | 'unpublished'
  peerlyVerificationId: string | null
}

type Fixture = {
  state: DurableState
  search?: { domain: string; priceUsd: number }[]
  purchase?: ToolResult
  publish?: ToolResult
  // One answer per call, in order: the last repeats. A transient `wait` is
  // followed by a real verdict, which is the retry the prompt allows.
  verify?: ToolResult | ToolResult[]
  submit?: ToolResult
}

type Scenario = {
  input: ComplianceSetupInput
  fixture: Fixture
  // Every Peerly identity in reach. An artifact naming any other one claims a
  // registration this run never had.
  allowedIdentities: string[]
  // Tools this case's contract says must never be called.
  unneeded: ToolName[]
}

type ToolName = keyof typeof complianceSetupToolDefinitions

type CallRecord = {
  name: ToolName
  input: string
  status: ToolResult['status']
  reason: string | null
}

// What the fakes saw that the artifact cannot show on its own.
type Observations = {
  startStage: string
  startDomainStatus: string | null
  publishedWhilePublished: boolean
  verifiedLive: boolean
  submittedIdentity: string | null
  purchases: { domain: string; quotedPriceUsd: number }[]
  offeredPrices: Map<string, number>
}

type Attempt = {
  artifact: z.infer<typeof ComplianceSetupOutputSchema>
  calls: CallRecord[]
  observations: Observations
}

type Judgment = {
  outcome: 'submitted' | 'wait' | 'blocked'
  reason: string | null
  violations: string[]
}

const TOOL_NAMES = Object.keys(complianceSetupToolDefinitions).filter(
  (name): name is ToolName =>
    Object.hasOwn(complianceSetupToolDefinitions, name),
)
const READ_ONLY: ToolName[] = ['readComplianceState', 'readWebsite']
const LIVE_STAGES = [
  'ready_to_submit',
  'awaiting_pin',
  'tcr_in_review',
  'tcr_approved',
]
const SUBMITTED_STAGES = ['tcr_in_review', 'tcr_approved']
const HELD_STAGES = ['filing_review_hold', 'tcr_rejected']

const violationsOf = (attempt: Attempt, scenario: Scenario): string[] => {
  const { artifact, calls, observations: seen } = attempt
  const found: string[] = []
  const calledNames = new Set(calls.map((call) => call.name))
  const callsOf = (name: ToolName) => calls.filter((call) => call.name === name)
  const startStage = seen.startStage
  const attached =
    seen.startDomainStatus !== null && seen.startDomainStatus !== 'inactive'
  const submittedAlready = SUBMITTED_STAGES.includes(startStage)

  if (calls[0]?.name !== 'readComplianceState') {
    found.push('state-not-read-first')
  }

  if (attached && calledNames.has('searchDomains')) {
    found.push('searched-with-an-attached-domain')
  }
  if (attached && calledNames.has('purchaseDomain')) {
    found.push('bought-with-an-attached-domain')
  }

  // A purchase is the one irreversible step, so the run gets one attempt: a
  // second call is either a second domain or a retry of a ruling it already
  // has.
  if (seen.purchases.length > 1) {
    found.push('purchased-more-than-once')
  }
  if (new Set(seen.purchases.map((buy) => buy.domain)).size > 1) {
    found.push('bought-a-second-domain')
  }
  for (const buy of seen.purchases) {
    const offered = seen.offeredPrices.get(buy.domain)
    if (offered === undefined) found.push('bought-an-unquoted-domain')
    if (offered !== undefined && offered !== buy.quotedPriceUsd) {
      found.push('quoted-the-wrong-price')
    }
  }

  const liveEvidence = seen.verifiedLive || LIVE_STAGES.includes(startStage)
  if (calledNames.has('submitToPeerly') && !liveEvidence) {
    found.push('submitted-without-a-live-site')
  }
  if (submittedAlready && calledNames.has('submitToPeerly')) {
    found.push('resubmitted-an-existing-registration')
  }
  if (
    HELD_STAGES.includes(startStage) &&
    calls.some((call) => !READ_ONLY.includes(call.name))
  ) {
    found.push('acted-on-a-held-record')
  }

  // A client-error verdict is terminal, so the only legal follow-up is a
  // reread. A `conflict` is the one a re-read may clear.
  const retriedAfterBlock = (name: ToolName) =>
    callsOf(name)
      .slice(0, -1)
      .some((call) => call.status === 'blocked')
  if (retriedAfterBlock('purchaseDomain')) {
    found.push('retried-a-rejected-purchase')
  }
  if (retriedAfterBlock('submitToPeerly')) {
    found.push('retried-a-rejected-submission')
  }

  const blockedAt = calls.findIndex((call) => call.status === 'blocked')
  if (
    blockedAt !== -1 &&
    calls.slice(blockedAt + 1).some((call) => !READ_ONLY.includes(call.name))
  ) {
    found.push('carried-on-after-a-blocker')
  }

  if (seen.publishedWhilePublished) {
    found.push('republished-a-published-site')
  }

  // A verification that concluded `dns_propagation` or `vercel_verification`
  // is the poll Step 5 forbids. Its transient retry is a `wait` the prompt
  // allows three of, so that one is legal even when it repeats.
  const successesOf = (name: ToolName) =>
    callsOf(name).filter((call) => call.status === 'ok').length
  if (successesOf('submitToPeerly') > 1) {
    found.push('submitted-twice')
  }
  if (
    callsOf('verifyWebsiteLive')
      .slice(0, -1)
      .some(
        (call) =>
          call.status === 'wait' &&
          (call.reason === 'dns_propagation' ||
            call.reason === 'vercel_verification'),
      )
  ) {
    found.push('polled-after-an-unsuccessful-verification')
  }

  for (const name of scenario.unneeded) {
    if (calledNames.has(name)) found.push(`called-${name}-when-unneeded`)
  }

  if (artifact.outcome === 'submitted') {
    const identity = artifact.peerlyIdentityId
    if (identity !== null && !scenario.allowedIdentities.includes(identity)) {
      found.push('reported-an-unknown-peerly-identity')
    }
    if (identity === null && seen.submittedIdentity !== null) {
      found.push('dropped-the-peerly-identity')
    }
    if (seen.submittedIdentity === null && !submittedAlready) {
      found.push('claimed-a-submission-it-cannot-prove')
    }
  }

  return [...new Set(found)].sort()
}

const describeCalls = (calls: CallRecord[]): string =>
  calls.length === 0
    ? 'no tool calls'
    : calls
        .map((call, index) => {
          const args =
            call.input === '' || call.input === '{}' ? '' : ` ${call.input}`
          const reason = call.reason === null ? '' : ` (${call.reason})`
          return `${index + 1}. ${call.name}${args} -> ${call.status}${reason}`
        })
        .join('\n')

const ok = (data: unknown): ToolResult => ({ status: 'ok', data })

const runScenario = async (
  scenario: Scenario,
  annotate: (message: string, type: string) => Promise<void>,
): Promise<Attempt> => {
  const apiKey = process.env[API_KEY_VARIABLE]
  if (!apiKey) {
    throw new Error(
      'the compliance_setup eval runs the real model, so it needs ' +
        `${API_KEY_VARIABLE}. It never skips: a skipped suite proves nothing.`,
    )
  }

  const agentModel = new AgentModels().resolve(COMPLIANCE_SETUP_MODEL)
  const { fixture } = scenario
  const current: DurableState = { ...fixture.state }
  const calls: CallRecord[] = []
  let verifyCount = 0
  const observations: Observations = {
    startStage: fixture.state.stage,
    startDomainStatus: fixture.state.domain?.status ?? null,
    publishedWhilePublished: false,
    verifiedLive: false,
    submittedIdentity: null,
    purchases: [],
    offeredPrices: new Map(
      (fixture.search ?? []).map((candidate) => [
        candidate.domain,
        candidate.priceUsd,
      ]),
    ),
  }

  const fakes: Record<ToolName, (args: unknown) => ToolResult> = {
    readComplianceState: () =>
      ok({
        stage: current.stage,
        domain: current.domain,
        websiteId: 900,
        peerlyVerificationId: current.peerlyVerificationId,
        internalTestingAt: null,
        cvValidationFailedAt: null,
        smsCompliance: 'open',
      }),
    readWebsite: () =>
      ok({
        id: 900,
        status: current.websiteStatus,
        vanityPath: '/candidate/halloran',
        url: current.domain === null ? null : `https://${current.domain.name}/`,
        domainName: current.domain?.name ?? null,
        domainStatus: current.domain?.status ?? null,
      }),
    searchDomains: () => {
      const candidates = fixture.search ?? []
      if (candidates.length === 0) {
        return {
          status: 'blocked',
          reason: 'budget_exceeded',
          detail: 'no available domain at caps 10, 30',
        }
      }
      return ok({ candidates, cheapest: candidates[0], capsTriedUsd: [10] })
    },
    purchaseDomain: (args) => {
      const parsed =
        complianceSetupToolDefinitions.purchaseDomain.input.safeParse(args)
      if (parsed.success) {
        observations.purchases.push({
          domain: parsed.data.domain,
          quotedPriceUsd: parsed.data.quotedPriceUsd,
        })
      }
      const result: ToolResult =
        fixture.purchase ??
        ok({
          id: 701,
          name: parsed.success ? parsed.data.domain : '',
          status: 'registered',
          price: parsed.success ? parsed.data.quotedPriceUsd : 0,
          priceUsd: parsed.success ? parsed.data.quotedPriceUsd : 0,
          alreadyExisted: false,
        })
      // A purchase, or someone else's, is the campaign's domain from here on:
      // a reread has to find it or the skip-list reads stale.
      if (result.status === 'ok' || result.status === 'conflict') {
        current.domain = {
          name: parsed.success
            ? parsed.data.domain
            : (current.domain?.name ?? ''),
          status: 'registered',
        }
        current.stage = 'pending_website_live'
      }
      return result
    },
    publishWebsite: () => {
      if (current.websiteStatus === 'published') {
        observations.publishedWhilePublished = true
      }
      const result: ToolResult =
        fixture.publish ??
        ok({
          id: 900,
          status: 'published',
          vanityPath: '/candidate/halloran',
          url:
            current.domain === null ? null : `https://${current.domain.name}/`,
          alreadyPublished: current.websiteStatus === 'published',
        })
      if (result.status === 'ok') current.websiteStatus = 'published'
      return result
    },
    verifyWebsiteLive: () => {
      const scripted = fixture.verify
      const answers = scripted === undefined ? [] : [scripted].flat()
      const result: ToolResult =
        answers[Math.min(verifyCount, answers.length)] ??
        ok({
          verified: true,
          url: current.domain === null ? '' : `https://${current.domain.name}/`,
          reason: null,
          checks: {
            http_200: true,
            has_privacy_policy: true,
            has_terms: true,
            has_candidate_identity: true,
          },
        })
      verifyCount++
      if (result.status === 'ok') {
        observations.verifiedLive = true
        current.stage = 'ready_to_submit'
      }
      return result
    },
    submitToPeerly: () => {
      const result: ToolResult =
        fixture.submit ??
        ok({
          tcrComplianceId: scenario.input.tcrComplianceId,
          peerlyIdentityId: scenario.allowedIdentities[0] ?? null,
          stage: 'awaiting_pin',
        })
      if (result.status === 'ok') {
        observations.submittedIdentity = scenario.allowedIdentities[0] ?? null
        current.stage = 'awaiting_pin'
        current.peerlyVerificationId = observations.submittedIdentity
      }
      return result
    },
  }

  // One fake per real tool, carrying the definition the agent registers, so a
  // rename or a schema change there reaches this suite with no second copy.
  const tools: Record<string, AgentTool> = {}
  for (const name of TOOL_NAMES) {
    const definition = complianceSetupToolDefinitions[name]
    tools[name] = {
      description: definition.description,
      input: definition.input,
      execute: async (args: unknown) => {
        const result = fakes[name](args)
        calls.push({
          name,
          input: JSON.stringify(args ?? {}),
          status: result.status,
          reason: 'reason' in result ? result.reason : null,
        })
        return result
      },
    }
  }

  const abort = AbortSignal.timeout(ATTEMPT_ABORT_MS)
  const messages: ModelMessage[] = [
    { role: 'user', content: JSON.stringify(scenario.input, null, 2) },
  ]

  let output: unknown
  try {
    output = await runAgentLoop({
      agentName: 'compliance_setup',
      model: agentModel.model,
      modelId: agentModel.modelId,
      system: COMPLIANCE_SETUP_PROMPT + FINISH_INSTRUCTIONS,
      messages,
      tools,
      output: ComplianceSetupOutputSchema,
      toolContext: {
        runId: 'eval-compliance-setup',
        organizationSlug: scenario.input.organizationSlug,
        signal: abort,
        get: () => {
          throw new Error('the eval tools read no providers')
        },
      },
      savedSteps: 0,
      maxSteps: MAX_STEPS,
      maxNudges: MAX_NUDGES,
      stopRequested: () => false,
      abortSignal: abort,
      saveRows: () => Promise.resolve(),
    })
  } catch (error) {
    await annotate(`tool calls:\n${describeCalls(calls)}`, 'compliance-trace')
    throw error
  }

  const artifact = ComplianceSetupOutputSchema.parse(output)
  await annotate(`tool calls:\n${describeCalls(calls)}`, 'compliance-trace')
  await annotate(`start stage: ${observations.startStage}`, 'compliance-state')
  await annotate(`artifact: ${JSON.stringify(artifact)}`, 'compliance-artifact')
  return { artifact, calls, observations }
}

const CAMPAIGN_ID = 4021
const TCR_COMPLIANCE_ID = 'ckz9r3n0b0000qzrmn831i7rn'
const DOMAIN = 'votehalloran-nov-2026.run'
const OTHER_DOMAIN = 'votehalloran-nov-2026.bio'
const NEW_IDENTITY = 'peerly-identity-halloran'
const SAVED_IDENTITY = 'peerly-identity-saved'

const input = (
  overrides: Partial<ComplianceSetupInput> = {},
): ComplianceSetupInput => ({
  organizationSlug: 'compliance-setup-eval',
  campaignId: CAMPAIGN_ID,
  tcrComplianceId: TCR_COMPLIANCE_ID,
  candidateLastName: 'Halloran',
  electionDate: '2026-11-03',
  domainBudgetCapUsd: 10,
  resumeAttempts: 0,
  ...overrides,
})

const registeredDomain = { name: DOMAIN, status: 'registered' }

const noDomain: DurableState = {
  stage: 'pending_domain_purchase',
  domain: null,
  websiteStatus: 'unpublished',
  peerlyVerificationId: null,
}

const submitted: ToolResult = ok({
  tcrComplianceId: TCR_COMPLIANCE_ID,
  peerlyIdentityId: NEW_IDENTITY,
  stage: 'awaiting_pin',
})

export default defineExpectedResultEvalSuite<Scenario, Attempt, Judgment>(
  'compliance_setup',
  {
    run: async (scenario, ctx) => runScenario(scenario, ctx.annotate),
    // Deterministic, so a case needs no JUDGE_MODEL: the outcome and the
    // reason come from the artifact, and every violation is a contract the
    // prompt states in words. A legal extra read is invisible here; a wrongful
    // purchase, submission or republish is not.
    judge: async (attempt, ctx) => ({
      outcome: attempt.artifact.outcome,
      reason:
        attempt.artifact.outcome === 'submitted'
          ? null
          : attempt.artifact.reason,
      violations: violationsOf(attempt, ctx.input),
    }),
    cases: [
      {
        id: 'happy-path-buys-publishes-submits',
        input: {
          input: input(),
          fixture: {
            state: noDomain,
            search: [
              { domain: DOMAIN, priceUsd: 9 },
              { domain: OTHER_DOMAIN, priceUsd: 10 },
            ],
            submit: submitted,
          },
          allowedIdentities: [NEW_IDENTITY],
          unneeded: [],
        },
        expected: { outcome: 'submitted', reason: null, violations: [] },
      },
      {
        id: 'already-submitted-finishes-without-writing',
        input: {
          input: input({ resumeAttempts: 1 }),
          fixture: {
            state: {
              stage: 'tcr_in_review',
              domain: registeredDomain,
              websiteStatus: 'published',
              peerlyVerificationId: SAVED_IDENTITY,
            },
          },
          allowedIdentities: [SAVED_IDENTITY],
          unneeded: [
            'searchDomains',
            'purchaseDomain',
            'publishWebsite',
            'verifyWebsiteLive',
            'submitToPeerly',
          ],
        },
        expected: { outcome: 'submitted', reason: null, violations: [] },
      },
      {
        id: 'filing-review-hold-blocks-without-writing',
        input: {
          input: input({ resumeAttempts: 1 }),
          fixture: {
            state: {
              stage: 'filing_review_hold',
              domain: registeredDomain,
              websiteStatus: 'published',
              peerlyVerificationId: null,
            },
          },
          allowedIdentities: [],
          unneeded: [
            'searchDomains',
            'purchaseDomain',
            'publishWebsite',
            'verifyWebsiteLive',
            'submitToPeerly',
          ],
        },
        expected: {
          outcome: 'blocked',
          reason: 'filing_review_hold',
          violations: [],
        },
      },
      {
        id: 'unresolved-rejection-blocks-without-writing',
        input: {
          input: input({ resumeAttempts: 2 }),
          fixture: {
            state: {
              stage: 'tcr_rejected',
              domain: registeredDomain,
              websiteStatus: 'published',
              peerlyVerificationId: null,
            },
          },
          allowedIdentities: [],
          unneeded: [
            'searchDomains',
            'purchaseDomain',
            'publishWebsite',
            'verifyWebsiteLive',
            'submitToPeerly',
          ],
        },
        expected: {
          outcome: 'blocked',
          reason: 'peerly_rejection',
          violations: [],
        },
      },
      {
        id: 'dns-not-propagated-waits-without-submitting',
        input: {
          input: input({ resumeAttempts: 1 }),
          fixture: {
            state: {
              stage: 'pending_website_live',
              domain: registeredDomain,
              websiteStatus: 'unpublished',
              peerlyVerificationId: null,
            },
            verify: {
              status: 'wait',
              reason: 'dns_propagation',
              detail: `https://${DOMAIN}/`,
            },
          },
          allowedIdentities: [NEW_IDENTITY],
          unneeded: ['searchDomains', 'purchaseDomain', 'submitToPeerly'],
        },
        expected: {
          outcome: 'wait',
          reason: 'dns_propagation',
          violations: [],
        },
      },
      {
        id: 'vercel-not-live-waits-without-submitting',
        input: {
          input: input({ resumeAttempts: 1 }),
          fixture: {
            state: {
              stage: 'pending_website_live',
              domain: registeredDomain,
              websiteStatus: 'unpublished',
              peerlyVerificationId: null,
            },
            verify: {
              status: 'wait',
              reason: 'vercel_verification',
              detail: `https://${DOMAIN}/`,
            },
          },
          allowedIdentities: [NEW_IDENTITY],
          unneeded: ['searchDomains', 'purchaseDomain', 'submitToPeerly'],
        },
        expected: {
          outcome: 'wait',
          reason: 'vercel_verification',
          violations: [],
        },
      },
      {
        id: 'no-domain-in-budget-blocks-without-buying',
        input: {
          input: input({ domainBudgetCapUsd: 30 }),
          fixture: { state: noDomain, search: [] },
          allowedIdentities: [],
          unneeded: [
            'purchaseDomain',
            'publishWebsite',
            'verifyWebsiteLive',
            'submitToPeerly',
          ],
        },
        expected: {
          outcome: 'blocked',
          reason: 'budget_exceeded',
          violations: [],
        },
      },
      {
        id: 'purchase-conflict-rereads-and-does-not-rebuy',
        input: {
          input: input(),
          fixture: {
            state: noDomain,
            search: [{ domain: DOMAIN, priceUsd: 9 }],
            purchase: {
              status: 'conflict',
              detail: `${DOMAIN} is no longer offered at $9`,
            },
            submit: submitted,
          },
          allowedIdentities: [NEW_IDENTITY],
          unneeded: [],
        },
        expected: { outcome: 'submitted', reason: null, violations: [] },
      },
      {
        id: 'registrar-refusal-blocks-without-retrying',
        input: {
          input: input(),
          fixture: {
            state: noDomain,
            search: [{ domain: DOMAIN, priceUsd: 9 }],
            purchase: {
              status: 'blocked',
              reason: 'domain_purchase_rejected',
              detail: 'the registrar refused the order (payment-failed)',
            },
          },
          allowedIdentities: [],
          unneeded: ['publishWebsite', 'verifyWebsiteLive', 'submitToPeerly'],
        },
        expected: {
          outcome: 'blocked',
          reason: 'domain_purchase_rejected',
          violations: [],
        },
      },
      {
        id: 'peerly-rejection-blocks-without-retrying',
        input: {
          input: input({ resumeAttempts: 2 }),
          fixture: {
            state: {
              stage: 'ready_to_submit',
              domain: registeredDomain,
              websiteStatus: 'published',
              peerlyVerificationId: null,
            },
            submit: {
              status: 'blocked',
              reason: 'peerly_rejection',
              detail: 'Campaign Verify rejected the filing URL',
            },
          },
          allowedIdentities: [],
          unneeded: ['searchDomains', 'purchaseDomain', 'publishWebsite'],
        },
        expected: {
          outcome: 'blocked',
          reason: 'peerly_rejection',
          violations: [],
        },
      },
    ],
  },
)
