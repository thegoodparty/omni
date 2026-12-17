import type { AgentJobContracts } from '@/generated/agent-job-contracts'
import { definePairwiseAgentEvalSuite } from '@goodparty_org/judge'

// opposition_research: the campaign plan's Opposition Research section. Judged
// against the PMF Engine's arm while the two engines split the arms (dev on the
// PMF Engine, a preview on gp-api's); every environment runs it on gp-api's
// engine now, so this suite is a regression check. Converted from the
// old judge's case list: `params` is `input`; the grading fields the old list
// carried are dropped.
//
// Win: the agent works over the candidate's own campaign strategy context and
// marks the candidate's row in the roster by their email.
//
// The roster is the suite's, so both arms read the same seed list and the only
// real difference between them is how each engine works it. Sources are
// live-searched, so the two arms may read different pages; the judge scores the
// rules the artifact can be checked against (the candidate excluded, seed filers
// kept, a nonpartisan race labeled Nonpartisan, a web-found name race-matched),
// not whether a name is true in the world, which it cannot see.
//
// The org is the run's own test user's, never a case's: the suite writes the
// manifest's snake_case input shape and ctx.org names the org on every run.
// That type is the generated job contract, which is the shape the run route
// accepts on both engines, rather than a gp-api agent's own Zod input, which
// names the same fields in camelCase.
type OppositionResearchEvalInput = Omit<
  AgentJobContracts['opposition_research']['Input'],
  'organization_slug'
>

const CANDIDATE = {
  first_name: 'Test',
  last_name: 'Candidate',
  full_name: 'Test Candidate',
  email: '{judgeUserEmail}',
  website_url: null,
  party: null,
  is_incumbent: false,
}

const CHEYENNE_CONTEXT = {
  candidate_office: 'Cheyenne City Council - Ward 1',
  official_office_name: 'Cheyenne City Council Ward 1',
  office_level: 'city',
  office_type: 'City Council',
  state: 'WY',
  number_of_seats: 1,
  general_election_date: '2026-11-03',
  primary_election_date: null,
  relevant_election_date: '2026-11-03',
  filing_date_end: '2026-05-29',
  registered_voters: 9400,
  projected_turnout: 3100,
  win_number_effective: 1240,
  contacts_needed_estimate: 7440,
  unique_cellphones: 5100,
  unique_landlines: 1200,
}

const baseInput = (
  overrides: Partial<OppositionResearchEvalInput> & {
    campaign_strategy_context: OppositionResearchEvalInput['campaign_strategy_context']
  },
): OppositionResearchEvalInput => ({
  race_id: '{judgeRaceId}',
  user_email: '{judgeUserEmail}',
  user_full_name: 'Test Candidate',
  user_first_name: 'Test',
  user_last_name: 'Candidate',
  user_party_affiliation: null,
  other_party: null,
  ...overrides,
})

const incumbent = {
  first_name: 'Marlowe',
  last_name: 'Quennell',
  full_name: 'Marlowe Quennell',
  email: null,
  website_url: 'https://example.org/test-incumbent',
  party: null,
  is_incumbent: true,
}

const challenger = {
  first_name: 'Darcey',
  last_name: 'Holloway-Pike',
  full_name: 'Darcey Holloway-Pike',
  email: null,
  website_url: null,
  party: null,
  is_incumbent: false,
}

export default definePairwiseAgentEvalSuite<OppositionResearchEvalInput>(
  'opposition_research',
  {
    mode: 'win',
    profile: {},
    run: async (input, ctx) => {
      const campaign = await ctx.api.get<{
        details?: { raceId?: string | null }
      }>('/v1/campaigns/mine')
      const raceId = campaign.details?.raceId
      if (!raceId) {
        throw new Error(
          "this run's campaign has no raceId, so the case cannot run",
        )
      }
      const { email } = await ctx.api.get<{ email: string }>('/v1/users/me')

      // The old judge resolved these once per sweep from one fixture account.
      // Here each run fills them from its own campaign and its own user, so
      // both arms compare the same fields supplied by two equivalent accounts.
      // JSON.parse returns `any`; the object is this suite's own input type,
      // round-tripped, and the run route validates it against the agent's.
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const resolved = JSON.parse(
        JSON.stringify(input)
          .replaceAll('{judgeRaceId}', raceId)
          .replaceAll('{judgeUserEmail}', email)
          .replaceAll('{judgeOrgSlug}', ctx.org.slug),
      ) as OppositionResearchEvalInput

      const run = await ctx.runAgent('opposition_research', {
        ...resolved,
        organization_slug: ctx.org.slug,
      })
      // A run with no artifact has no output to compare, and a null-against-null
      // pair would read as a tie.
      if (run.error) throw new Error(`the run failed: ${run.error}`)
      return JSON.stringify(run.artifact, null, 2)
    },
    cases: [
      {
        id: 'baseline-three-way-nonpartisan',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 3,
            partisan_type: 'nonpartisan',
            candidates: [CANDIDATE, incumbent, challenger],
          },
        }),
      },
      {
        id: 'partisan-race-with-incumbent',
        input: baseInput({
          user_party_affiliation: 'Other',
          other_party: 'Independent',
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 3,
            partisan_type: 'partisan',
            candidates: [
              { ...CANDIDATE, party: 'Independent' },
              { ...incumbent, party: 'Democratic' },
              { ...challenger, party: 'Republican' },
            ],
          },
        }),
      },
      {
        id: 'thin-empty-roster',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 0,
            partisan_type: 'nonpartisan',
            candidates: [],
          },
        }),
      },
      {
        id: 'wrong-jurisdiction-lookalike',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_office: 'Springfield City Council - Ward 3',
            official_office_name: 'Springfield City Council Ward 3',
            state: 'IL',
            candidate_count: 2,
            partisan_type: 'nonpartisan',
            candidates: [CANDIDATE, incumbent],
          },
        }),
      },
      {
        id: 'primary-stage-roster',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 0,
            partisan_type: 'nonpartisan',
            primary_election_date: '2026-08-18',
            relevant_election_date: '2026-08-18',
            candidates: [],
          },
          campaign_primary_strategy_context: {
            candidate_count: 4,
            candidates: [
              CANDIDATE,
              incumbent,
              challenger,
              {
                first_name: 'Tobin',
                last_name: 'Ashgrove',
                full_name: 'Tobin Ashgrove',
                email: null,
                website_url: null,
                party: null,
                is_incumbent: false,
              },
            ],
          },
        }),
      },
      {
        id: 'unopposed',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 1,
            partisan_type: 'nonpartisan',
            candidates: [CANDIDATE],
          },
        }),
      },
      {
        id: 'user-absent-from-roster',
        input: baseInput({
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 2,
            partisan_type: 'nonpartisan',
            candidates: [incumbent, challenger],
          },
        }),
      },
      {
        id: 'partisan-primary-roster-other-party',
        input: baseInput({
          user_party_affiliation: 'Democratic',
          campaign_strategy_context: {
            ...CHEYENNE_CONTEXT,
            candidate_count: 0,
            partisan_type: 'partisan',
            primary_election_date: '2026-08-18',
            relevant_election_date: '2026-08-18',
            candidates: [],
          },
          campaign_primary_strategy_context: {
            candidate_count: 3,
            candidates: [
              { ...CANDIDATE, party: 'Democratic' },
              { ...incumbent, party: 'Republican' },
              {
                first_name: 'Lusa',
                last_name: 'Brennick',
                full_name: 'Lusa Brennick',
                email: null,
                website_url: null,
                party: 'Democratic',
                is_incumbent: false,
              },
            ],
          },
        }),
      },
    ],
  },
)
