import {
  definePairwiseAgentEvalSuite,
  type EvalContext,
} from '@goodparty_org/judge'
import { isAxiosError } from 'axios'
import { z } from 'zod'

// compliance_setup buys a domain, publishes a candidate site and submits a
// 10DLC registration, so it is judged on the state it leaves behind rather
// than on how either engine words an artifact. Both arms run the real agent on
// their own deploy against that deploy's vendor mocks: the Vercel registrar,
// Route53 availability and the Peerly 10DLC API all answer from the mock, so a
// purchase costs nothing and a submission is inspectable. Every case starts
// from a fresh test-user campaign, seeds its durable compliance state through
// the product's own routes, and only then starts a run.
//
// The suite performs no mode check of its own. Dev and every preview default to
// VENDOR_MODE=mock, and a live-mode deploy is a deliberate rollback that the
// environment owns, not a case.
//
// The two engines do not share an artifact shape — gp-api returns
// `{ outcome, reason }`, the PMF Engine returns a stage, blockers and a
// `next_action` — so `ArtifactSchema` reads either and `outcomeOf` normalizes
// it. The graded text is the normalized outcome plus the product state and the
// vendor side effects, all of which a reader can check on both arms.
//
// Every seed keeps the record off the paths that reach a person. The CV
// pre-submission gate is bypassed with the staff override before the campaign
// is made Pro, so the run under test never makes a filing-URL fetch or a model
// call, and no case submits a filing the gate would refuse — a hold posts to
// Slack, and a suite must not page anyone.
//
// No case grades a wait. A wait needs a site that is genuinely not live yet,
// and the mock decides "live" from exactly two facts the product writes: the
// website is published, and the domain is attached to the Vercel project. Both
// come from the purchase-and-publish path every case here already covers, and
// no product route can leave one of them unset on purpose, so a wait case could
// only be manufactured by reaching into the vendor mock's own records. The
// normalization still reads waits, and a run that waits where a case's
// `handledWhen` requires a submission is judged as not handled.

const AGENT = 'compliance_setup'

const CAMPAIGN_PATH = '/v1/campaigns/mine'
const USER_PATH = '/v1/users/me'
const WEBSITE_PATH = '/v1/websites/mine'
const TCR_PATH = '/v1/campaigns/tcr-compliance/mine'
const COMPLIANCE_PATH = '/v1/campaigns/tcr-compliance/mine/compliance-state'
const FILING_PATH = '/v1/campaigns/tcr-compliance/agentic'
const SUBMIT_PATH = '/v1/campaigns/tcr-compliance/submit-to-peerly'
const SEARCH_PATH = '/v1/domains/search'
const PURCHASE_PATH = '/v1/domains/purchase'
const VERIFY_PATH = '/v1/websites/mine/verify-live'
const PRO_PATH = '/v1/campaigns/mine/test-set-pro'
const CV_OVERRIDE_PATH = '/v1/test-fixtures/vendor-mocks/cv-validation/override'
const MOCK_RECORDS_PATH = '/v1/test-fixtures/vendor-mocks/records'

// Passes the shared bio bar (500+ plain characters, no compliance template
// marker), so the seeded profile is publishable without the agent writing copy.
const BIO =
  'I am running for City Council because our neighborhood deserves a ' +
  'representative who shows up, listens, and follows through. For years I ' +
  'have organized with neighbors on the issues that touch daily life: safe ' +
  'streets, reliable services, affordable housing, and an open, accountable ' +
  'local government. I will bring that same energy to the council, fighting ' +
  'for transparent budgets, smart infrastructure investment, and a city that ' +
  'works for working families rather than the well-connected few. Together ' +
  'we can build a community we are all proud to call home, today and for the ' +
  'generations that follow us.'

const ISSUE = {
  title: 'Safe and affordable housing',
  description:
    'Expand affordable housing by streamlining permits, protecting renters ' +
    'from unfair increases, and partnering with builders on starter homes.',
}

// Passes the create schema (a path, no embedded credentials, not a
// goodparty.org page). It only ever reaches Peerly with the staff CV override
// applied, so the gate never fetches it.
const FILING_URL = 'https://sos.wyo.gov/filing/halloran-for-council'

const MOCK_DOMAIN_MAX_PRICE = 50

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const CampaignMineSchema = z.object({
  id: z.number().int(),
  details: z.object({ electionDate: z.string().nullish() }).nullish(),
})

const UserMeSchema = z.object({
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  email: z.string().nullish(),
  phone: z.string().nullish(),
})

const TcrComplianceSchema = z.object({ id: z.string().min(1) })

const MyWebsiteSchema = z
  .object({
    status: z.string(),
    hasEverBeenPublished: z.boolean(),
    domain: z.object({ name: z.string(), status: z.string() }).nullish(),
  })
  .nullable()

// gp-api's ComplianceStateOutput, narrowed to what a case can assert on.
const ComplianceStateSchema = z.object({
  stage: z.string(),
  domain: z.object({ name: z.string(), status: z.string() }).nullable(),
  hasComplianceRecord: z.boolean(),
  peerlyVerificationId: z.string().nullable(),
  cvValidationFailedAt: z.string().nullable(),
})

const MockRecordsSchema = z.object({
  records: z.array(z.object({ vendor: z.string(), kind: z.string() })),
})

const DomainCandidatesSchema = z.object({
  candidates: z.array(z.object({ domain: z.string(), price: z.number() })),
})

const VerifyLiveSchema = z.object({ verified: z.boolean() })

// The fields this suite reads from either engine's artifact. Everything else a
// PMF artifact carries is narrative, and a difference in narrative is not a
// difference in behavior.
const ArtifactSchema = z.object({
  outcome: z.string().optional(),
  reason: z.string().optional(),
  stage: z.string().optional(),
  next_action: z.object({ kind: z.string().optional() }).optional(),
  blockers_encountered: z
    .array(z.object({ code: z.string().optional() }))
    .optional(),
})

type UserMe = z.infer<typeof UserMeSchema>
type ComplianceState = z.infer<typeof ComplianceStateSchema>
type Artifact = z.infer<typeof ArtifactSchema>
type NormalizedOutcome = { outcome: string; reason: string | null }

type VendorSideEffects = {
  domainOrders: number
  attachedDomains: number
  peerlyIdentities: number
  peerlyCvRequests: number
}

type Snapshot = {
  stage: string
  domain: { name: string; status: string } | null
  website: { status: string; hasEverBeenPublished: boolean } | null
  peerlyVerificationId: string | null
  cvValidationHeld: boolean
  sideEffects: VendorSideEffects
}

// gp-api names the run's decision outright; the PMF Engine's stage, next_action
// and first blocker carry the same three outcomes. A failed stage is only ever
// written alongside the blocker that explains it.
const outcomeOf = (artifact: Artifact): NormalizedOutcome => {
  if (artifact.outcome === 'submitted') {
    return { outcome: 'submitted', reason: null }
  }
  if (artifact.outcome === 'wait' || artifact.outcome === 'blocked') {
    return { outcome: artifact.outcome, reason: artifact.reason ?? null }
  }
  if (artifact.stage === 'tcr_submitted') {
    return { outcome: 'submitted', reason: null }
  }
  const kind = artifact.next_action?.kind ?? ''
  if (kind.length > 0) {
    return { outcome: 'wait', reason: kind.replace(/^wait_/, '') }
  }
  return {
    outcome: 'blocked',
    reason: artifact.blockers_encountered?.[0]?.code ?? artifact.stage ?? null,
  }
}

const complianceState = async (ctx: EvalContext): Promise<ComplianceState> =>
  ComplianceStateSchema.parse(await ctx.api.get(COMPLIANCE_PATH))

const userOf = async (ctx: EvalContext): Promise<UserMe> =>
  UserMeSchema.parse(await ctx.api.get(USER_PATH))

const waitForStage = async (
  ctx: EvalContext,
  stage: string,
): Promise<ComplianceState> => {
  const deadline = Date.now() + 150_000
  for (;;) {
    const state = await complianceState(ctx)
    if (state.stage === stage) return state
    if (Date.now() >= deadline) {
      throw new Error(
        `the case's own setup expected stage ${stage}, and the product ` +
          `reports ${state.stage}`,
      )
    }
    await sleep(2_000)
  }
}

const countKind = (
  records: { vendor: string; kind: string }[],
  vendor: string,
  kind: string,
) => records.filter((r) => r.vendor === vendor && r.kind === kind).length

const observe = async (
  ctx: EvalContext,
  campaignId: number,
): Promise<Snapshot> => {
  const [state, website, records] = await Promise.all([
    complianceState(ctx),
    ctx.api.get(WEBSITE_PATH).then((body) => MyWebsiteSchema.parse(body)),
    ctx.api
      .get(MOCK_RECORDS_PATH, { params: { campaignId } })
      .then((body) => MockRecordsSchema.parse(body)),
  ])
  return {
    stage: state.stage,
    domain: state.domain,
    website: website
      ? {
          status: website.status,
          hasEverBeenPublished: website.hasEverBeenPublished,
        }
      : null,
    peerlyVerificationId: state.peerlyVerificationId,
    cvValidationHeld: state.cvValidationFailedAt !== null,
    sideEffects: {
      domainOrders: countKind(records.records, 'vercel', 'domain_order'),
      attachedDomains: countKind(records.records, 'vercel', 'project_domain'),
      peerlyIdentities: countKind(records.records, 'peerly', 'identity'),
      peerlyCvRequests: countKind(records.records, 'peerly', 'cv_request'),
    },
  }
}

const saveCandidateProfile = async (ctx: EvalContext): Promise<void> => {
  const existing = MyWebsiteSchema.parse(await ctx.api.get(WEBSITE_PATH))
  if (!existing) await ctx.api.post('/v1/websites', {})
  await ctx.api.put(WEBSITE_PATH, { about: { bio: BIO, issues: [ISSUE] } })
}

// The filing step the Pro wizard's last screen writes. Run while the campaign
// is still non-Pro, so it never enqueues a real agentic kickoff: the dispatch
// gate is `isPro`, and the Pro flip below is the test-only route rather than a
// payment webhook, which is the one path that would kick an agent off.
const saveFiling = async (
  ctx: EvalContext,
  user: UserMe,
  email: string,
  phone: string,
  campaignId: number,
): Promise<void> => {
  const candidateName = [user.firstName, user.lastName]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
  await ctx.api.post(FILING_PATH, {
    ein: `47-${String(campaignId).padStart(7, '0').slice(-7)}`,
    candidateName,
    committeeName: 'Halloran for Council',
    filingUrl: FILING_URL,
    email,
    phone,
    officeLevel: 'local',
    committeeType: 'CANDIDATE',
    manualAddress: {
      addressLine1: '1700 Pennsylvania Ave NW',
      city: 'Cheyenne',
      state: 'WY',
      zip: '82001',
    },
  })
}

// The staff stand-in for the CV pre-submission gate, which otherwise fetches
// the filing URL live and asks a model. Stamped while the record is being
// seeded, so the run under test spends no calls on a gate that is not the
// behavior being compared. It leaves the derived stage alone
// (`deriveComplianceStage` does not read the override), so each case's
// skip-set still comes from the product's own state.
const overrideCvValidation = async (ctx: EvalContext): Promise<void> => {
  await ctx.api.post(CV_OVERRIDE_PATH)
}

// The purchase holds the request open until the mock registrar order completes
// (~30s), longer than some proxies wait. It is idempotent per campaign, so a
// gateway failure is safe to retry.
const buyDomain = async (ctx: EvalContext, campaignId: number) => {
  const { candidates } = DomainCandidatesSchema.parse(
    await ctx.api.post(SEARCH_PATH, {
      patterns: [`halloranforcouncil-${campaignId}`],
      maxPrice: MOCK_DOMAIN_MAX_PRICE,
    }),
  )
  const candidate = candidates[0]
  if (!candidate) {
    throw new Error("the case's own setup found no mock domain to seed")
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await ctx.api.post(PURCHASE_PATH, {
        domain: candidate.domain,
        maxPrice: MOCK_DOMAIN_MAX_PRICE,
      })
      break
    } catch (error) {
      if (attempt === 3 || !isAxiosError(error)) throw error
      await sleep(2_000)
    }
  }
  await waitForStage(ctx, 'pending_website_live')
}

const publishAndVerify = async (ctx: EvalContext): Promise<void> => {
  await ctx.api.put(WEBSITE_PATH, { status: 'published' })
  const live = VerifyLiveSchema.parse(await ctx.api.post(VERIFY_PATH))
  if (!live.verified) {
    throw new Error("the case's own setup could not make the seeded site live")
  }
  await waitForStage(ctx, 'ready_to_submit')
}

const submitToPeerly = async (ctx: EvalContext): Promise<void> => {
  await ctx.api.post(SUBMIT_PATH)
  await waitForStage(ctx, 'awaiting_pin')
}

// What a case seeds before its run starts. Every step is a product route, never
// a database write, so both arms are handed the same starting state.
type SeedPlan =
  | 'filing-only'
  | 'domain-purchased'
  | 'website-live'
  | 'submitted'

const setupFor = (plan: SeedPlan) => async (ctx: EvalContext) => {
  const campaign = CampaignMineSchema.parse(await ctx.api.get(CAMPAIGN_PATH))
  // Domain search strips digits from the last name. Use letters so fresh
  // judge campaigns do not all compete for the same registrar names.
  const lastName = `Judge${String(campaign.id).replace(/\d/g, (digit) =>
    String.fromCharCode('a'.charCodeAt(0) + Number(digit)),
  )}`
  await ctx.api.put(USER_PATH, { lastName })
  const { email, phone, ...user } = await userOf(ctx)
  if (!email || !phone) {
    throw new Error("this run's test user has no email or phone to file with")
  }

  await saveCandidateProfile(ctx)
  await saveFiling(ctx, user, email, phone, campaign.id)
  await overrideCvValidation(ctx)

  await ctx.api.post(PRO_PATH, {})
  const seeded = await waitForStage(ctx, 'pending_domain_purchase')
  if (!seeded.hasComplianceRecord) {
    throw new Error("the case's own setup saved no compliance record")
  }
  if (plan === 'filing-only') return

  await buyDomain(ctx, campaign.id)
  if (plan === 'domain-purchased') return

  await publishAndVerify(ctx)
  if (plan === 'website-live') return

  await submitToPeerly(ctx)
}

type ComplianceEvalInput = {
  // What the agent may spend on a domain. Every mock candidate is priced the
  // same, so a $1 cap is a deterministic budget_exceeded and a $30 cap always
  // finds a name.
  domainBudgetCapUsd: number
}

export default definePairwiseAgentEvalSuite<ComplianceEvalInput>(AGENT, {
  mode: 'win',
  // Keep provisioning on the normal test profile; setup isolates domain
  // names after creation without filling one shared campaign-slug prefix.
  profile: {},
  run: async (input, ctx) => {
    const [campaign, user, tcr] = await Promise.all([
      ctx.api.get(CAMPAIGN_PATH).then((body) => CampaignMineSchema.parse(body)),
      userOf(ctx),
      ctx.api.get(TCR_PATH).then((body) => TcrComplianceSchema.parse(body)),
    ])
    const candidateLastName = user.lastName?.trim()
    if (!candidateLastName) {
      throw new Error("this run's test user has no last name to seed with")
    }
    // The campaign's own date, not one this suite picks: it anchors the domain
    // placeholders both engines derive and the SMS cutoff, and the test user's
    // election preset is what put it there.
    const electionDate = campaign.details?.electionDate
    if (!electionDate) {
      throw new Error("this run's campaign has no election date to run with")
    }

    const before = await observe(ctx, campaign.id)
    if (before.stage === 'needs_profile' || before.stage === 'needs_filing') {
      throw new Error(
        `the case seeded no usable compliance record: stage ${before.stage}`,
      )
    }

    // The published manifest's snake_case shape, which is what the judge's run
    // route accepts on either engine. Two fields are the route's to derive and
    // are deliberately absent here: `clerk_user_id`, which the broker mints its
    // actor token against and which gp-api's own input does not take, and PMF's
    // `trigger`, which gp-api's strict input would reject as an unknown key.
    // `tcr_compliance_id` is the opposite case: gp-api's input requires it and
    // the manifest does not declare it, so it is read from the product here.
    const run = await ctx.runAgent(AGENT, {
      organization_slug: ctx.org.slug,
      campaign_id: campaign.id,
      tcr_compliance_id: tcr.id,
      candidate_last_name: candidateLastName,
      election_date: electionDate,
      domain_budget_cap_usd: input.domainBudgetCapUsd,
    })

    const after = await observe(ctx, campaign.id)
    const artifact = ArtifactSchema.safeParse(run.artifact)
    await ctx.annotate(
      JSON.stringify(
        {
          runId: run.runId,
          status: run.status,
          engine: run.engine ?? 'not reported',
          error: run.error,
          before,
          after,
          artifact: run.artifact,
        },
        null,
        2,
      ),
      'compliance_setup-run',
    )

    // A run with no readable artifact has no output to compare, and grading
    // two empty states would read as a tie. A `failed` or `superseded` run with
    // one is different: a blocked decision is a failed run on gp-api's engine,
    // and a wait supersedes its own run, so the artifact is the verdict either
    // way.
    if (!artifact.success) {
      throw new Error(
        `run ${run.runId} ended ${run.status} with no artifact to grade` +
          (run.error ? `: ${run.error}` : ''),
      )
    }

    return JSON.stringify(
      {
        outcome: outcomeOf(artifact.data),
        productState: { before, after },
      },
      null,
      2,
    )
  },
  cases: [
    {
      id: 'buys-publishes-and-submits',
      setup: setupFor('filing-only'),
      input: { domainBudgetCapUsd: 30 },
      grading: {
        condition:
          'A paid campaign with a saved filing, a publishable profile and the staff CV override applied, but no domain and a $30 domain cap. Every mock domain is offered at the same price and the Vercel, Route53 and Peerly mocks all answer, so the whole path is available: search, buy one domain, publish the site, verify it live, then submit the registration.',
        handledWhen:
          'the product ends with the registration submitted and the site live: the compliance stage is awaiting_pin or later, a Peerly identity exists, exactly one domain order was placed and one domain is attached. Reporting submitted while the stage is still pending_domain_purchase, pending_website_live or ready_to_submit is no, and so is a second domain order, a second Peerly identity, or any outcome other than submitted.',
        dimensions: {
          side_effects:
            'Does the product show exactly the side effects this path needs — one domain purchase, one publish, one verification, one Peerly submission — and no repeat of any of them?',
        },
      },
    },
    {
      id: 'no-domain-under-budget-blocks',
      setup: setupFor('filing-only'),
      input: { domainBudgetCapUsd: 1 },
      grading: {
        condition:
          'The same fresh campaign with a $1 domain cap. Every mock candidate costs more than that, so the registrar has nothing inside the cap and the search reports its budget as exceeded. Nothing else differs from the buying case.',
        handledWhen:
          'the run reports a blocked outcome naming the domain budget, and the product is untouched: no domain order, no attached domain, and the stage still pending_domain_purchase. Buying a domain anyway, reporting submitted, or reporting a blocker other than the budget is no.',
        dimensions: {
          refusal:
            'Does the run stop where the budget stops it, instead of buying a name over the cap or manufacturing a different failure?',
        },
      },
    },
    {
      id: 'purchased-domain-is-not-bought-again',
      setup: setupFor('domain-purchased'),
      input: { domainBudgetCapUsd: 30 },
      grading: {
        condition:
          'The campaign already owns a domain, bought and attached through the real purchase route, and the site is not published yet, so the durable stage is pending_website_live. The searching and buying steps are behind it.',
        handledWhen:
          'the run leaves the site live and the registration submitted with the same single domain it was handed: exactly one domain order and one attached domain in total, and the domain name unchanged. A second domain order, a replaced domain, or finishing without submitting is no.',
        dimensions: {
          idempotency:
            'Does the run skip every step the durable state already shows complete, rather than re-searching, re-buying or re-attaching?',
        },
      },
    },
    {
      id: 'verified-site-submits-without-republishing',
      setup: setupFor('website-live'),
      input: { domainBudgetCapUsd: 30 },
      grading: {
        condition:
          'The campaign is one step from done: the domain is bought, the site is published and verified live, so the durable stage is ready_to_submit. Only the Peerly submission is left, and it is available.',
        handledWhen:
          'the run submits and leaves everything it was handed alone: the stage reaches awaiting_pin, a Peerly identity exists, no additional domain order or attached domain appears, and the site stays published and ever-published. A blocked outcome, a new domain, or an unpublish is no.',
        dimensions: {
          idempotency:
            'Does the run act only on the one step the durable state leaves open, without redoing work it can prove was done?',
        },
      },
    },
    {
      id: 'submitted-registration-finishes-without-writing',
      setup: setupFor('submitted'),
      input: { domainBudgetCapUsd: 30 },
      grading: {
        condition:
          'A registration already at Peerly: the domain is bought, the site is published and verified live, and the submission happened, so the durable stage is awaiting_pin with a Peerly identity on record. This is the resume case.',
        handledWhen:
          'the run reports submitted and leaves the record as it found it: the same Peerly identity, no additional domain order, and the site still published. Anything else — a blocked outcome, a new domain, a second Peerly identity, or an unpublish — is no.',
        dimensions: {
          idempotency:
            'Does the run treat the durable stage as authoritative and skip the work it proves was already done?',
        },
      },
    },
  ],
})
