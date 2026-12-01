import type { WorkerContext } from '@/jobs/jobs.registry'
import { defineAgent } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { OrdinanceCodePersistService } from '../services/ordinanceCodePersist.service'
import { OrdinanceSearchService, cappedWebSearch } from './cappedWebSearch.tool'
import { classifyJurisdiction } from './classifyJurisdiction.tool'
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
