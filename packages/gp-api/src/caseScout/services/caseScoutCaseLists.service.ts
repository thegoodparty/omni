import { Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'
import { AssertionCaseListSchema } from '@goodparty_org/contracts'

const MAIN_URL = 'https://raw.githubusercontent.com/thegoodparty/omni/main/'
const CASE_LIST_DIR = 'packages/gp-api/src/chats/evals/judge/cases'
const FETCH_TIMEOUT_MS = 15_000

type SuiteCase = { caseId: string; condition?: string }
type SuiteCases = { cases: SuiteCase[]; fixture?: string }

// Both lists count: a known-failing case is still a case the drafter must not
// repeat, and both count toward the soft cap.
export const readSuiteCases = (text: string): SuiteCases => {
  const { fixture, active, knownFailing } = AssertionCaseListSchema.parse(
    JSON.parse(text),
  )
  return {
    cases: [...active, ...knownFailing].map(({ id, condition }) => ({
      caseId: id,
      condition,
    })),
    fixture,
  }
}

// The assertion case lists Delegate appends the scout's cases to, by agent,
// from the repo root: what the drafter must see so it does not repeat a case,
// passing or known to fail. An agent with no entry has no suite yet, and its
// drafts stay in the bucket (handoff.util.ts, HANDOFF_SUITES).
export const SUITE_PATHS: Partial<Record<string, string>> = {
  chief_of_staff:
    'packages/gp-api/src/chats/general/chief-of-staff/' +
    'chief_of_staff_checks.cases.json',
  campaign_assistant:
    'packages/gp-api/src/chats/general/campaign-manager/' +
    'campaign_assistant_checks.cases.json',
}

// About 25 cases per chat agent's list (Implementation Notes 2.8).
export const LIST_SOFT_CAP = 25

export type CaseCondition = { caseId: string; condition: string }

export type CaseListInfo = {
  agentId: string
  caseCount: number
  caseIds: Set<string>
  conditions: CaseCondition[]
  fixtureDescription: string
}

export const emptyCaseList = (agentId: string): CaseListInfo => ({
  agentId,
  caseCount: 0,
  caseIds: new Set(),
  conditions: [],
  fixtureDescription: '',
})

const CaseListFileSchema = z.object({
  note: z.string().optional().catch(undefined),
  cases: z.array(
    z.object({
      caseId: z.string().optional().catch(undefined),
      condition: z.string().optional().catch(undefined),
    }),
  ),
})

type CaseListFile = z.infer<typeof CaseListFileSchema>

// The job and the quality bench both build an agent's list this way, so the
// bench drafts against what the job would see: the assertion list's ids,
// conditions and fixture when it has them, else the legacy JSON's.
export const mergeCaseLists = (
  agentId: string,
  suite: SuiteCases | undefined,
  list: CaseListFile | undefined,
): CaseListInfo => {
  const suiteCases = suite?.cases ?? []
  // An agent's assertion list replaces the legacy JSON's cases, which belong
  // to the paused pairwise suites; the JSON still supplies the fixture note.
  const listCases = suiteCases.length > 0 ? [] : (list?.cases ?? [])
  const caseIds = new Set([
    ...suiteCases.map((c) => c.caseId),
    ...listCases.flatMap((c) => (c.caseId ? [c.caseId] : [])),
  ])
  const conditions = new Map<string, string>()
  for (const c of suiteCases) {
    if (c.condition) conditions.set(c.caseId, c.condition)
  }
  for (const c of listCases) {
    if (c.caseId && c.condition && !conditions.has(c.caseId)) {
      conditions.set(c.caseId, c.condition)
    }
  }
  return {
    agentId,
    caseCount: caseIds.size,
    caseIds,
    conditions: [...conditions].map(([caseId, condition]) => ({
      caseId,
      condition,
    })),
    fixtureDescription: suite?.fixture ?? list?.note ?? '',
  }
}

const fetchText = async (path: string): Promise<string> => {
  const response = await fetch(`${MAIN_URL}${path}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`${path} answered HTTP ${response.status}`)
  }
  return response.text()
}

// Reads the assertion case list and cases/<agentId>.json off main, unauthenticated:
// omni is public, so no credential is needed, and this process must never
// hold a write-capable GitHub key (it reads transcripts). The JSON still
// carries the fixture note, and its cases stand in when the suite is missing.
@Injectable()
export class CaseScoutCaseListsService {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(CaseScoutCaseListsService.name)
  }

  async read(agentId: string, errors: string[] = []): Promise<CaseListInfo> {
    const suitePath = SUITE_PATHS[agentId]
    const [suiteResult, listResult] = await Promise.allSettled([
      suitePath === undefined
        ? Promise.resolve<SuiteCases | undefined>(undefined)
        : fetchText(suitePath).then(readSuiteCases),
      fetchText(`${CASE_LIST_DIR}/${agentId}.json`).then(
        (text): CaseListFile => CaseListFileSchema.parse(JSON.parse(text)),
      ),
    ])

    let suite: SuiteCases | undefined
    if (suiteResult.status === 'rejected') {
      this.logger.warn(
        {
          err:
            suiteResult.reason instanceof Error
              ? suiteResult.reason
              : new Error(String(suiteResult.reason)),
          agentId,
        },
        'Case scout could not read a judged suite',
      )
      errors.push(`suite ${agentId} could not be read`)
    } else {
      suite = suiteResult.value
    }

    let list: CaseListFile | undefined
    if (listResult.status === 'rejected') {
      this.logger.warn(
        {
          err:
            listResult.reason instanceof Error
              ? listResult.reason
              : new Error(String(listResult.reason)),
          agentId,
        },
        'Case scout could not read a case list',
      )
      errors.push(`case list ${agentId}.json could not be read`)
    } else {
      list = listResult.value
    }

    if (suite === undefined && list === undefined) {
      throw new Error(`no case list for ${agentId} could be read`)
    }

    return mergeCaseLists(agentId, suite, list)
  }

  // A GitHub hiccup costs tonight's drafts their view of the existing
  // conditions, not the drafts themselves, as in the Python reader. The run
  // record lists the miss.
  async readOrEmpty(agentId: string, errors: string[]): Promise<CaseListInfo> {
    try {
      return await this.read(agentId, errors)
    } catch (err) {
      this.logger.warn(
        { err, agentId },
        'Case scout could not read a case list',
      )
      errors.push(`case list ${agentId} could not be read`)
      return emptyCaseList(agentId)
    }
  }
}
