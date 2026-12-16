// The picker's bound from code to suites. A row says "a diff touching `path`
// may reach these suites, and no others." The picker chooses only inside the
// most specific row covering a changed file, and code drops anything outside
// it (reach.ts), so a row that is too wide is spend and a row that is too
// narrow is a miss.
//
// `reach` tells the picker how to read a change to the row's path:
// - `every`: code that runs for every suite in the row (the model client, the
//   agent loop), so a behavior change there reaches all of them.
// - `keyed`: one entry per agent, so a change reaches only the agents whose
//   own entry changed. Code checks the suite id is on a changed line.
// - `some`: shared by the row's suites, each change touching only some.

export type RowReach = 'every' | 'keyed' | 'some'

export interface CodeMapRow {
  readonly path: string
  readonly suites: readonly string[]
  readonly reach: RowReach
  readonly note: string
}

const CHAT_SUITES = [
  'chief_of_staff',
  'chief_of_staff_checks',
  'campaign_assistant',
  'campaign_assistant_checks',
  'ordinance_flow',
  'priority_flow',
  'briefing_annotation',
] as const

export interface SuiteDirectory {
  readonly path: string
  readonly suites: readonly string[]
}

const BACKGROUND_SUITES = [
  'campaign_tracker_tasks',
  'compliance_setup',
  'find_existing_ordinances',
  'meeting_briefing',
  'meeting_schedule',
  'opportunities_and_challenges',
  'opposition_research',
  'race_opponent_actions',
  'race_opponent_collection',
  'race_opponent_summary',
  'self_research',
  'top_community_issues',
  'trending_issues',
] as const

const CASE_SCOUT_SUITES = ['caseScoutGate', 'caseScoutDeidentifier'] as const
const LLM_SUITES = [
  ...CHAT_SUITES,
  ...BACKGROUND_SUITES,
  ...CASE_SCOUT_SUITES,
  'sms_review',
  'priority_focus_rating',
]

const COS_DIR = 'packages/gp-api/src/chats/general/chief-of-staff/'

export const CODE_MAP: readonly CodeMapRow[] = [
  {
    path: 'packages/gp-api/src/llm/',
    suites: LLM_SUITES,
    reach: 'every',
    note: 'Shared inference for agents, Case Scout, SMS review and Focus ratings.',
  },
  {
    path: 'packages/gp-api/src/caseScout/',
    suites: CASE_SCOUT_SUITES,
    reach: 'some',
    note: 'Case Scout drafting, gate and model inputs.',
  },
  {
    path: 'packages/gp-api/src/outreach/services/outreachSmsReview.service.ts',
    suites: ['sms_review'],
    reach: 'every',
    note: 'Model-based SMS review.',
  },
  {
    path: 'packages/gp-api/src/priorities/services/priorityFocusRating.service.ts',
    suites: ['priority_focus_rating'],
    reach: 'every',
    note: 'Priority Focus Rating research prompt and structured extraction.',
  },
  {
    path: 'packages/gp-api/src/chats/general/types/chatScopeHandler.ts',
    suites: CHAT_SUITES,
    reach: 'every',
    note:
      'The shared handler contract every chat scope implements against ' +
      '(CHAT_SCOPE_HANDLERS). A shape change here can alter all five ' +
      "chat agents' turn handling at once.",
  },
  {
    path: 'packages/gp-api/src/chats/general/services/chatScopeRegistry.service.ts',
    suites: CHAT_SUITES,
    reach: 'every',
    note: 'Resolves which handler serves a chat turn for all five scopes.',
  },
  {
    path: 'packages/gp-api/src/chats/general/chat-tools/',
    suites: CHAT_SUITES,
    reach: 'some',
    note: 'Tool implementations shared across the chat agents.',
  },
  {
    path: 'packages/gp-api/src/chats/general/crm-tools/',
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'campaign_assistant',
      'campaign_assistant_checks',
    ],
    reach: 'some',
    note:
      'CRM tool implementations the chief-of-staff and campaign-manager ' +
      'chats call into.',
  },
  {
    path: 'packages/gp-api/src/chats/general/product-knowledge/',
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'campaign_assistant',
      'campaign_assistant_checks',
    ],
    reach: 'some',
    note:
      "The assistants' product map (root AGENTS.md: 'The Campaign Manager " +
      "and Chief of Staff answer product questions from that map').",
  },
  {
    path: 'packages/contracts/src/chats/',
    suites: CHAT_SUITES,
    reach: 'some',
    note: 'Shared chat contract shapes (cards, attachments) all five read.',
  },
  // Files inside one agent's own directory that another agent imports. A file
  // under a suite directory reaches only that directory's suites, through the
  // floor, unless a row here covers it, so these rows are what keep a real
  // cross-agent import visible. They are kept by hand: nothing checks that a
  // new import between agent directories has a row.
  {
    path: `${COS_DIR}chiefOfStaff.handler.ts`,
    suites: ['chief_of_staff', 'chief_of_staff_checks', 'priority_flow'],
    reach: 'some',
    note: 'Priority flow reads its constituent data provider tokens.',
  },
  {
    path: `${COS_DIR}services/constituentDataScope.ts`,
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'campaign_assistant',
      'campaign_assistant_checks',
      'priority_flow',
      'briefing_annotation',
    ],
    reach: 'some',
    note:
      'Priority flow and briefing annotation build their constituent data ' +
      'scope here; the Campaign Manager builds its contact overlay table.',
  },
  {
    path: `${COS_DIR}services/constituentDimensions.serveAgentVoters.ts`,
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'priority_flow',
      'briefing_annotation',
    ],
    reach: 'some',
    note: 'Serve dimensions behind constituentDataScope.ts.',
  },
  {
    path: `${COS_DIR}services/constituentSuggestedDimensions.serveAgentVoters.ts`,
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'priority_flow',
      'briefing_annotation',
    ],
    reach: 'some',
    note: 'Serve suggested dimensions behind constituentDataScope.ts.',
  },
  {
    path: `${COS_DIR}services/composeHandoff.tool.ts`,
    suites: [
      'chief_of_staff',
      'chief_of_staff_checks',
      'campaign_assistant',
      'campaign_assistant_checks',
    ],
    reach: 'some',
    note: 'The compose handoff tool both assistants offer.',
  },
  {
    path: `${COS_DIR}services/communityIssueRead.`,
    suites: ['chief_of_staff', 'chief_of_staff_checks', 'priority_flow'],
    reach: 'some',
    note: 'The community issue read port, adapter and tool.',
  },
  {
    path: `${COS_DIR}services/managedCivicPanel.tools.ts`,
    suites: ['chief_of_staff', 'chief_of_staff_checks', 'priority_flow'],
    reach: 'some',
    note: 'Managed civic panel tools and timeline.',
  },
  {
    path: 'packages/gp-api/src/chats/general/priority-flow/services/priorityFlowOutreach.service.ts',
    suites: CHAT_SUITES,
    reach: 'some',
    note:
      'Imported by the Chief of Staff and Campaign Manager handlers and by ' +
      'the shared chat-tools outreach readers.',
  },
  {
    path: 'packages/gp-api/src/chats/briefing-chats/services/districtResolver.service.ts',
    suites: CHAT_SUITES,
    reach: 'every',
    note: 'Every chat handler resolves its district through this service.',
  },
  {
    path: 'packages/gp-api/src/campaigns/tcrCompliance/',
    suites: ['compliance_setup'],
    reach: 'some',
    note: 'Compliance setup reads and submits the saved 10DLC registration.',
  },
  {
    path: 'packages/gp-api/src/websites/',
    suites: ['compliance_setup'],
    reach: 'some',
    note: 'Compliance setup buys a domain and publishes and verifies a site.',
  },
  {
    path: 'packages/gp-api/src/agents/agents.registry.ts',
    suites: BACKGROUND_SUITES,
    reach: 'keyed',
    note: 'One entry per gp-api agent: a change reaches the agents it edits.',
  },
  // Each tool row names the agents whose own files import the tool. Kept by
  // hand, like the cross-agent rows above: a new importer needs adding here.
  {
    path: 'packages/gp-api/src/agents/tools/queryDatabricks.ts',
    suites: ['top_community_issues', 'race_opponent_actions'],
    reach: 'some',
    note: 'The scoped Databricks read tool.',
  },
  {
    path: 'packages/gp-api/src/agents/tools/checkLink.ts',
    suites: [
      'campaign_tracker_tasks',
      'find_existing_ordinances',
      'top_community_issues',
      'trending_issues',
    ],
    reach: 'some',
    note: 'The link check tool.',
  },
  {
    path: 'packages/gp-api/src/agents/',
    suites: BACKGROUND_SUITES,
    reach: 'every',
    note: 'The background-agent runtime every gp-api agent runs on.',
  },
]

const isCatchAll = (row: CodeMapRow, registry: ReadonlySet<string>): boolean =>
  row.suites.length === registry.size &&
  row.suites.every((id) => registry.has(id))

// A catch-all row does not count as coverage: a new suite still needs a row of
// its own, or a place in a coarse row that falls short of every suite.
export const codeMapSuites = (
  registrySuites: readonly string[],
  rows: readonly CodeMapRow[] = CODE_MAP,
): ReadonlySet<string> => {
  const registry = new Set(registrySuites)
  return new Set(
    rows
      .filter((row) => !isCatchAll(row, registry))
      .flatMap((row) => row.suites),
  )
}
