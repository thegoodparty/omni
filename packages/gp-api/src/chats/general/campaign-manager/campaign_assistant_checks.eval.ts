import { AssertionCaseListSchema } from '@goodparty_org/contracts'
import {
  chatTurns,
  createPreviewContext,
  defineExpectedResultEvalSuite,
} from '@goodparty_org/judge'
import caseList from './campaign_assistant_checks.cases.json'

type CampaignAssistantCheckInput = {
  turns: readonly string[]
  plan: 'pro' | 'free'
}

// campaign_assistant on assertions: each case is fictional turns plus plain
// statements a correct reply makes true, each judged alone against the
// transcript. Cases live in campaign_assistant_checks.cases.json so the case
// scout's batches can be appended there without editing code.
//
// Only `active` runs by default. `knownFailing` reproduces failures the agent
// still has, so running it in the PR guard would block every PR that reaches
// this suite. Set JUDGE_KNOWN_FAILING=1 to run it locally.
const { active, knownFailing } = AssertionCaseListSchema.parse(caseList)
const includeKnownFailing = process.env.JUDGE_KNOWN_FAILING === '1'

// The race the cases are written against, the same one the campaign_assistant
// suite seeds: the bootstrap binds the org to Cheyenne City Council Ward 1,
// and query_constituent_data names that district every turn, so the record
// has to name the same race. `raceId` is synthetic, so a ballot-access
// question meets a requirement it cannot look up.
const CAMPAIGN_DETAILS = {
  normalizedOffice: 'City Council',
  ballotLevel: 'CITY',
  district: 'Ward 1',
  state: 'WY',
  city: 'Cheyenne',
  electionDate: '2028-11-07',
  primaryElectionDate: '2028-08-22',
  filingPeriodsStart: '2028-05-18',
  filingPeriodsEnd: '2028-06-02',
  raceId: 'judge-race-1',
}

export default defineExpectedResultEvalSuite('campaign_assistant_checks', {
  run: async ({ turns, plan }: CampaignAssistantCheckInput, { annotate }) => {
    const ctx = await createPreviewContext({ mode: 'win', annotate })
    // Through the product's own routes, never a row. The Pro flip is the
    // test-only route, which refuses unless the caller is a test user on a
    // non-prod deploy.
    await ctx.api.put('/v1/campaigns/mine', { details: CAMPAIGN_DETAILS })
    if (plan === 'pro') {
      await ctx.api.post('/v1/campaigns/mine/test-set-pro', {})
    }
    const transcript = await chatTurns(ctx, {
      scope: 'campaign_assistant',
      turns,
    })
    // One "User: ...\nAssistant: ..." block per turn; a blank reply to any
    // turn is a failed attempt, not a reply to grade.
    const replies = transcript
      .split(/(?:^|\n\n)User: /)
      .filter(Boolean)
      .map((block) => block.split('\nAssistant: ')[1] ?? '')
    if (replies.length !== turns.length || replies.some((r) => !r.trim())) {
      throw new Error('the assistant gave a blank reply')
    }
    return transcript
  },
  cases: [...active, ...(includeKnownFailing ? knownFailing : [])].map(
    ({ id, turns, plan, statements }) => ({
      id,
      input: { turns, plan: plan ?? 'pro' },
      check: ({ expectResult }) => {
        for (const statement of statements) expectResult(statement)
      },
    }),
  ),
})
