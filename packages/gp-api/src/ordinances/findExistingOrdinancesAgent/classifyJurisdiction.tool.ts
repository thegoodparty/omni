import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'
import { classifyOffice, STATE_OFFICE_HARD_STOP } from './ordinanceJurisdiction'

const classifyInput = z.object({
  office: z
    .string()
    .describe(
      'The office from the run input, verbatim, e.g. "Ramsey City Council"',
    ),
  state: z.string().describe('The two-letter state from the run input'),
  county: z
    .string()
    .nullish()
    .describe('The county from the run input, if it carried one'),
})

// The derivation the prompt describes, computed. The model reads the same rules
// in prose, but a state office must not depend on how one run reads them: the
// judge found a run return a found code for a state legislative seat, which is
// an input property, not a judgement call. This also names the township case,
// where a same-named office must not settle on a guessed county.
//
// It is a tool rather than engine state so the agent gets it with no change to
// the run loop, and so the same function is testable on its own.
export const classifyJurisdiction = defineTool({
  description:
    'Classify the run input BEFORE searching: returns the jurisdiction kind ' +
    '(state, county, township, municipal), the place name to match, and the ' +
    'county only if the input itself named one. Call it first. A `state` ' +
    'result means there is no municipal code: submit the hard stop ' +
    `(code_found ${STATE_OFFICE_HARD_STOP.code_found}, data_quality ` +
    `"${STATE_OFFICE_HARD_STOP.data_quality}", confidence ` +
    `"${STATE_OFFICE_HARD_STOP.confidence}", code_source null, ` +
    'verified_evidence saying the office is state-level) and search nothing. ' +
    'A `township` result with `county: null` must not be resolved to one ' +
    'same-named township: report data_quality "ambiguous", or name the county ' +
    'and the page evidence that fixes it.',
  input: classifyInput,
  execute: async ({ office, county }) => {
    const jurisdiction = classifyOffice(office, county)
    return {
      ok: true,
      ...jurisdiction,
      ...(jurisdiction.kind === 'state' && {
        hard_stop: STATE_OFFICE_HARD_STOP,
      }),
      ...(jurisdiction.kind === 'township' &&
        jurisdiction.county === null && {
          collision_risk:
            'many townships share this name across counties; do not settle ' +
            'on one without page evidence of the county, and prefer ' +
            'data_quality "ambiguous"',
        }),
    }
  },
})

// The one input-bound contradiction the output schema cannot see: a state
// legislative office with a found code. `onArtifact` runs the same check on the
// way into the product, so a run cannot persist a code the input forbids even
// if the model submits one.
export const contradictionWithInput = (
  input: { office: string; county?: string | null },
  output: { code_found: boolean },
): string | null =>
  classifyOffice(input.office, input.county).kind === 'state' &&
  output.code_found
    ? `office "${input.office}" is a state-level seat, so no municipal code ` +
      'exists for it; a found result contradicts the input'
    : null
