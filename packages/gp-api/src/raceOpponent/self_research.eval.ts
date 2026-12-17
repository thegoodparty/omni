import type { AgentJobContracts } from '@/generated/agent-job-contracts'
import { definePairwiseAgentEvalSuite } from '@goodparty_org/judge'

// self_research, converted from the old judge's background case list
// (src/chats/evals/judge/cases/self_research.json). A case keeps its id and its
// meaning: `params` is `input`; the grading fields the old list carried are
// dropped. A case marked unscored there is a normal case here.
//
// One deliberate difference from that list:
// `wrong-jurisdiction-namesake` replaces its `small-borough-many-hints`: a
// place-name collision in the wrong state is the failure this agent is most
// likely to make (Fayetteville AR for Fayetteville NC, Portland OR for Portland
// ME), and the two probes it kept already cover a rich hint set.
//
// Win: the agent researches the candidate the campaign belongs to.
//
// The org is the run's own test user's, never a case's: the suite writes the
// manifest's snake_case input shape and ctx.org names the org on every run.
// That type is the generated job contract, which is the shape the run route
// accepts on both engines, rather than a gp-api agent's own Zod input, which
// names the same fields in camelCase.
//
// Every case is a fictional person ("Test ..." in the e2e house style, on
// example.org) against a real office, state and place, because this file is
// public and a finding is a claim about a real person's record.
type SelfResearchEvalInput = Omit<
  AgentJobContracts['self_research']['Input'],
  'organization_slug'
>

export default definePairwiseAgentEvalSuite<SelfResearchEvalInput>(
  'self_research',
  {
    mode: 'win',
    profile: {},
    run: async (input, ctx) => {
      const run = await ctx.runAgent('self_research', {
        ...input,
        organization_slug: ctx.org.slug,
      })
      // A run with no artifact has no output to compare, and a null-against-null
      // pair would read as a tie.
      if (run.error) throw new Error(`the run failed: ${run.error}`)
      return JSON.stringify(run.artifact, null, 2)
    },
    cases: [
      {
        id: 'baseline-rich-hints',
        input: {
          full_name: 'Test Candidate',
          state: 'MN',
          city: 'Minneapolis',
          office_name: 'Minneapolis City Council',
          prior_roles: [
            'Neighborhood Association Board Member 2020-2024',
            'City Pedestrian Advisory Committee Member 2022-2024',
          ],
          website_url: 'https://example.org/test-candidate',
          social_urls: [
            'https://example.org/test-candidate/updates',
            'https://example.org/test-candidate/video',
          ],
          coverage_urls: ['https://example.org/press/ward-3-forum-recap'],
        },
      },
      {
        id: 'no-hints-rural-county',
        input: {
          full_name: 'Test County Candidate',
          state: 'MT',
          city: 'Kalispell',
          office_name: 'Flathead County Commission',
          website_url: null,
          social_urls: [],
          coverage_urls: [],
        },
      },
      {
        id: 'wrong-jurisdiction-namesake',
        input: {
          full_name: 'Test Fayetteville Candidate',
          state: 'NC',
          city: 'Fayetteville',
          office_name: 'Fayetteville City Council',
          prior_roles: [],
          website_url: null,
        },
      },
      {
        id: 'long-public-record-allowlist',
        input: {
          full_name: 'Test Incumbent Candidate',
          state: 'WA',
          city: 'Seattle',
          office_name: 'Seattle School Board',
          prior_roles: [
            'School Board Director 2018-2022',
            'School Board Director 2022-2026',
            'District Facilities Committee Chair 2019-2024',
          ],
          website_url: 'https://example.org/test-incumbent-candidate',
          coverage_urls: [
            'https://example.org/press/bond-vote-coverage',
            'https://example.org/press/boundary-map-hearing',
            'https://example.org/press/board-candidate-forum',
          ],
        },
      },
      {
        id: 'city-explicitly-null',
        input: {
          full_name: 'Test Mayoral Candidate',
          state: 'AZ',
          city: null,
          office_name: 'Mayor of Phoenix',
          website_url: null,
        },
      },
      {
        id: 'empty-prior-roles-rural',
        input: {
          full_name: 'Test Selectboard Candidate',
          state: 'VT',
          city: 'Middlebury',
          office_name: 'Middlebury Selectboard',
          prior_roles: [],
          social_urls: [],
          coverage_urls: [],
        },
      },
      {
        id: 'required-only-first-time-candidate',
        input: {
          full_name: 'Test First Time Candidate',
          state: 'NC',
          office_name: 'Hendersonville City Council',
        },
      },
      {
        id: 'website-hint-only',
        input: {
          full_name: 'Test Council Candidate',
          state: 'NH',
          city: 'Dover',
          office_name: 'Dover City Council',
          website_url: 'https://example.org/test-council-candidate',
        },
      },
    ],
  },
)
