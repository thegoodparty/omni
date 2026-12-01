import { describe, expect, it } from 'vitest'
import { FIND_EXISTING_ORDINANCES_PROMPT } from './findExistingOrdinances.prompt'

// The prompt is the runbook's instruction with this engine's runtime swapped.
// These are the properties that would silently change what the agent does.
describe('find_existing_ordinances prompt', () => {
  it('keeps the two-search cap and names the tool that enforces it', () => {
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain(
      '2 \`webSearch\` calls per run',
    )
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain('search_limit')
  })

  it('names this engine’s tools, not the PMF runtime’s', () => {
    for (const tool of [
      'webSearch',
      'fetchPage',
      'readCodePdf',
      'checkLink',
      'renderPage',
      'submitOutput',
    ]) {
      expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain(`\`${tool}\``)
    }
  })

  it('carries none of the PMF runtime’s vocabulary', () => {
    for (const gone of [
      'pmf_runtime',
      'PARAMS_FILE',
      'validate_output.py',
      '/workspace/',
      'WebSearch(',
      'http.download',
      'max_parallel_subagents',
    ]) {
      expect(FIND_EXISTING_ORDINANCES_PROMPT).not.toContain(gone)
    }
  })

  // a3-below_threshold's trace assertion is gone with the PMF transcript. What
  // remains checkable is that the rule is written, and reachable from the office
  // string alone: nothing on the web decides a state office's outcome.
  it('writes the state-office hard stop', () => {
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain('State-level')
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain(
      'There is no municipal code for a state legislative office',
    )
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain('skip straight to Step 7')
  })

  // The access kit needs a workspace and an upload channel this engine does not
  // have, so the prompt has to say the honest value rather than leaving the
  // model to invent saved files.
  it('says capture is not built on this engine', () => {
    expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain(
      '"saved": false, "files": []',
    )
  })

  it('keeps the resolution order and the same-name trap', () => {
    for (const marker of [
      'RESOLUTION ORDER',
      'Municode',
      'eCode360',
      'SAME-NAME TRAP',
      'Walled-host rule',
      'PDF content test',
    ]) {
      expect(FIND_EXISTING_ORDINANCES_PROMPT).toContain(marker)
    }
  })
})
