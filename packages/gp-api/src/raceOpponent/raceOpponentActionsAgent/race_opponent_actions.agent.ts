import { defineAgent } from '@/agents/defineAgent'
import { agentPeopleTools } from '@/agents/tools/peopleData'
import { RACE_OPPONENT_ACTIONS_PROMPT } from './race_opponent_actions.prompt'
import {
  RaceOpponentActionsInputSchema,
  RaceOpponentActionsOutputSchema,
} from './race_opponent_actions.schema'

// The race_opponent_actions experiment on gp-api's own agents: the chain's last
// link, turning the persisted summaries into stand-out action cards. It
// does not have web tools.
export const raceOpponentActionsAgent = defineAgent({
  historyVersion: 'scoped-people-data',
  input: RaceOpponentActionsInputSchema,
  output: RaceOpponentActionsOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: RACE_OPPONENT_ACTIONS_PROMPT,
  // The manifest's scope.data_required_unless. A run that read no warehouse data
  // may not submit cards claiming district numbers unless it declares one of
  // these, which is exactly the skip-Databricks degrade path.
  dataRequiredUnless: {
    field: 'haystaq_status',
    values: ['no_district', 'no_coverage'],
  },
  tools: {
    ...agentPeopleTools('win'),
  },
  // The actions persist, shared with the PMF Engine's result consumer. Resolved
  // lazily for the same import cycle the other two chain agents avoid that way.
  onArtifact: async (output, run, context) => {
    const { RaceOpponentPersistService } =
      await import('../services/raceOpponentPersist.service.js')
    await context
      .get(RaceOpponentPersistService)
      .onActionsArtifact({ runId: run.runId, artifact: output })
  },
  // Same release as the summary link: a fresh summary that landed while this
  // actions run was in flight still needs its cards regenerated.
  onFailure: async (run, context) => {
    const { RaceOpponentPersistService } =
      await import('../services/raceOpponentPersist.service.js')
    await context
      .get(RaceOpponentPersistService)
      .onActionsFailure({ runId: run.runId })
  },
})
