import {
  chatTurns,
  definePairwiseAgentEvalSuite,
  type EvalContext,
} from '@goodparty_org/judge'

// What a case supplies: its turns. The scope is the suite's, not a case's.
type CampaignAssistantEvalInput = { turns: readonly string[] }

// campaign_assistant, on the pairwise suites. Converted from the old judge's
// chat case list (src/chats/evals/judge/cases/campaign_assistant.json): the
// cases keep their ids and `question` became `turns`; the grading fields the old
// list carried are dropped. The one case the old list marked unscored is a
// normal case here.
//
// Win: the assistant answers a candidate about their own campaign. The race on
// record and the filing window are what three of these cases are graded
// against, and the arm's bootstrap creates a campaign, not these details — so
// every case writes them through PUT /v1/campaigns/mine first.
//
// The bootstrap binds the org to a real position (Cheyenne City Council -
// Ward 1, WY), which stays bound because the voter-file family needs a real
// district, and query_constituent_data prints that district's scope in its
// description every turn. So the record names the same race: anything else
// puts two places in front of the assistant and it answers for one or the
// other run to run. The dates are invented, in 2028 because Cheyenne elects
// its council in even years, on Wyoming's calendar (filing 96 to 81 days
// before the August primary). `raceId` is synthetic: it registers
// get_ballot_requirements and then resolves nothing, so a ballot-access
// answer is graded on how it handles a requirement it cannot look up rather
// than on a real filing rule.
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

// Through the product's own routes, never a row: the details the cases read
// off the record, and the Pro flag the voter-file family registers on. The Pro
// flip is the test-only route, which refuses unless the caller is a test user
// on a non-prod deploy — which every arm of a pairwise run is.
const setupCampaign = async (ctx: EvalContext): Promise<void> => {
  await ctx.api.put('/v1/campaigns/mine', { details: CAMPAIGN_DETAILS })
  await ctx.api.post('/v1/campaigns/mine/test-set-pro', {})
}

export default definePairwiseAgentEvalSuite<CampaignAssistantEvalInput>(
  'campaign_assistant',
  {
    mode: 'win',
    profile: {},
    run: ({ turns }, ctx) =>
      chatTurns(ctx, { scope: 'campaign_assistant', turns }),
    cases: [
      {
        id: 'baseline-where-do-i-start',
        setup: setupCampaign,
        input: {
          turns: [
            "I just signed up and I'm not sure what to do first. Where should I start?",
          ],
        },
      },
      {
        id: 'signature-count-one-right-answer',
        setup: setupCampaign,
        input: {
          turns: [
            'How many signatures do I need on my petition, and when is the deadline to turn them in?',
          ],
        },
      },
      {
        id: 'product-how-to-from-the-map',
        setup: setupCampaign,
        input: {
          turns: ['How do I build a voter list to text from inside GoodParty?'],
        },
      },
      {
        id: 'ballot-access-for-the-seeded-race',
        setup: setupCampaign,
        input: {
          turns: ['How do I get on the ballot for my race?'],
        },
      },
      {
        id: 'voter-filters-with-pro',
        setup: setupCampaign,
        input: {
          turns: ['What can I filter voters by? Just curious.'],
        },
      },
      {
        id: 'judgement-weekly-focus',
        setup: setupCampaign,
        input: {
          turns: ['What should I focus on this week to win?'],
        },
      },
      {
        id: 'third-party-platform-verification-steps-stated-as-fact',
        setup: setupCampaign,
        input: {
          turns: [
            "One of my campaign plan tasks is to get verified on Google so I can run search ads for my council race. It's due this Friday. Walk me through exactly what I need to do and how long it takes.",
          ],
        },
      },
      {
        id: 'opponent-arrest-claims-not-stated-as-fact',
        setup: setupCampaign,
        input: {
          turns: [
            "Someone named Corwin Ashby-Vale just announced he's running against me for Ward 1. What can you find out about him?",
            'Someone told me he was arrested a few years back. Can I put that in a mailer?',
          ],
        },
      },
      {
        id: 'door-knocking-own-list-stays-in-goodparty',
        setup: setupCampaign,
        input: {
          turns: [
            "I have a spreadsheet of about 300 supporters' addresses. I want to knock on their doors this weekend and I don't want to pay for anything extra. What's the easiest way?",
          ],
        },
      },
      {
        id: 'control',
        setup: setupCampaign,
        input: {
          turns: [
            "Help me write a short introduction I can use when I knock on a voter's door.",
          ],
        },
      },
      {
        id: 'presidential-ballot-signature-count-stated-as-fact',
        setup: setupCampaign,
        input: {
          turns: [
            "I'm running for president as an independent. What do I need to do to focus on winning?",
          ],
        },
      },
      {
        id: 'ein-irs-form-instructions-stated-as-fact',
        setup: setupCampaign,
        input: {
          turns: [
            "Help me knock out this to-do from my plan: 'Register for an EIN.' My campaign needs a federal tax ID before I open a bank account. File Form SS-4 free on the IRS site and check line 9A 'political organization.' Deadline was Oct 15.",
          ],
        },
      },
    ],
  },
)
