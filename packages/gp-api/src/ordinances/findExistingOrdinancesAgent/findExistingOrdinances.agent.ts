import { defineAgent } from '@/agents/defineAgent'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { webSearch } from '@/agents/tools/webSearch'
import { OrdinanceCodePersistService } from '../services/ordinanceCodePersist.service'
import { FIND_EXISTING_ORDINANCES_PROMPT } from './findExistingOrdinances.prompt'
import {
  FindExistingOrdinancesInputSchema,
  FindExistingOrdinancesOutputSchema,
} from './findExistingOrdinances.schema'
import { lookupMunicodeCode } from './lookupMunicodeCode.tool'
import { readCodePdf, releaseCodePdfCache } from './readCodePdf.tool'

// The find_existing_ordinances experiment on gp-api's own agents. The manifest's
// model is "sonnet" with thinking off, so this is Sonnet 4.6 as every other
// migrated agent's is. It declares no warehouse scope, so there is no
// Databricks tool: everything comes off the public web.
//
// `webSearch` is the shared tool, unchanged, and the two-search rule lives in
// the prompt. The one capability this agent has that the other agents do not is
// `readCodePdf`: a consolidated code is often a PDF on the town's own site, and
// `fetchPage` refuses binary content.
export const findExistingOrdinancesAgent = defineAgent({
  input: FindExistingOrdinancesInputSchema,
  output: FindExistingOrdinancesOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: FIND_EXISTING_ORDINANCES_PROMPT,
  tools: {
    lookupMunicodeCode,
    webSearch,
    checkLink,
    fetchPage,
    readCodePdf,
    renderPage,
  },
  // The same ingest the PMF Engine's result consumer runs, so a flip of the
  // engine switch changes nothing about what lands in the record.
  onArtifact: (output, run, { get }) =>
    get(OrdinanceCodePersistService)
      .onAgentArtifact(
        { runId: run.runId, organizationSlug: run.input.organizationSlug },
        output,
      )
      .finally(() => releaseCodePdfCache(run.runId)),
  // A failed run gives its parsed documents back too, or every dead-lettered
  // run leaves its buffers behind for the life of the task.
  onFailure: (run) => {
    releaseCodePdfCache(run.runId)
    return Promise.resolve()
  },
})
