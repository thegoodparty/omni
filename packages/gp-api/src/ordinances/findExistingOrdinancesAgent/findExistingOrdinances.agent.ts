import type { WorkerContext } from '@/jobs/jobs.registry'
import { defineAgent } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { OrdinanceCodePersistService } from '../services/ordinanceCodePersist.service'
import { OrdinanceSearchService, cappedWebSearch } from './cappedWebSearch.tool'
import {
  classifyJurisdiction,
  countyCheckConflict,
  countyCheckFor,
  lookupLimitConflict,
  metaCommentaryConflict,
  municodeLookupFailure,
  pickedOlderVersion,
  townshipConflict,
  townshipEvidenceFor,
} from './classifyJurisdiction.tool'
import { ORDINANCE_EVIDENCE_TOOLS } from './ordinanceEvidence'
import { FIND_EXISTING_ORDINANCES_PROMPT } from './findExistingOrdinances.prompt'
import {
  FindExistingOrdinancesInputSchema,
  FindExistingOrdinancesOutputSchema,
} from './findExistingOrdinances.schema'
import { lookupMunicodeCode } from './lookupMunicodeCode.tool'
import { OrdinancePdfService, readCodePdf } from './readCodePdf.tool'

// The per-run budgets a finished run gives back: its search count and the
// documents it parsed. Both are process state, so a run that never releases
// them leaves an entry behind for the life of the task.
const releaseRun = (runId: string, get: WorkerContext['get']) => {
  get(OrdinanceSearchService).release(runId)
  get(OrdinancePdfService).release(runId)
}

// The find_existing_ordinances experiment on gp-api's own agents. The manifest's
// model is "sonnet" with thinking off, so this is Sonnet 4.6 as every other
// migrated agent's is. It declares no warehouse scope, so there is no
// Databricks tool: everything comes off the public web.
export const findExistingOrdinancesAgent = defineAgent({
  input: FindExistingOrdinancesInputSchema,
  output: FindExistingOrdinancesOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: FIND_EXISTING_ORDINANCES_PROMPT,
  tools: {
    // The derivation and the Municode lookup are code, not prose the model has
    // to remember: the judge found a state seat return a found code and a
    // township settle on a guessed county, both of which are input properties.
    classifyJurisdiction,
    lookupMunicodeCode,
    // The instrument's name is the agent's, so the cap rides on the search the
    // model already knows how to use instead of a second, unused verb.
    webSearch: cappedWebSearch,
    checkLink,
    fetchPage,
    readCodePdf,
    renderPage,
  },
  // The run's own input and its output, checked where they meet, at submit:
  // a refusal comes back to the model as a tool error it fixes in the same run,
  // so observing a second county candidate is a corrected artifact rather than
  // a failed run. Only a positive observation fires it (the artifact names two
  // or more counties while claiming one code) — never the word "Township", and
  // never a classification guess, because the product dispatches without a
  // county and most townships are unique.
  validateOutput: (output, input, observed) =>
    townshipConflict(input, output, townshipEvidenceFor(input, observed)) ??
    // With no county in the input, a found township needs the alternatives
    // check spent and no second in-state county found. This is the a10 gap: the
    // run saw Burlington and Warren and recorded Morris without checking.
    countyCheckConflict(input, output, countyCheckFor(input, observed)) ??
    pickedOlderVersion(output, observed) ??
    // The artifact's own text: never narrate the intake (a5), and never claim a
    // codifier status the tool did not send — or stay silent about a wall it
    // did send (a2).
    metaCommentaryConflict(output) ??
    lookupLimitConflict(output, municodeLookupFailure(observed)),
  // The results the checks read: the two that can carry a county, and the PDF
  // reads that can carry a body-verified edition date. `boundObserved` gives
  // each its own window, so page reads never spend the searches' budget.
  validateOutputTools: ORDINANCE_EVIDENCE_TOOLS,
  // The same ingest the PMF Engine's result consumer runs: the artifact's
  // province checks, the per-org advisory lock, the older-run guard and
  // never-regress all live in one place so both engines reach them.
  onArtifact: (output, run, { get }) =>
    get(OrdinanceCodePersistService)
      .onAgentArtifact(
        { runId: run.runId, organizationSlug: run.input.organizationSlug },
        output,
      )
      .finally(() => releaseRun(run.runId, get)),
  // A failed run releases its budgets too, or every dead-lettered run would
  // leave a search count and its parsed documents behind.
  onFailure: (run, { get }) => {
    releaseRun(run.runId, get)
    return Promise.resolve()
  },
})
