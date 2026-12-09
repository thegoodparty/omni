import { createArmContext, type ArmName } from '../arm'
import type { VitestGlobals } from '../expectedResult'
import type { PairwiseAgentEvalSuite } from '../suite'
import { checkPair } from './case'

export const registerMicroSuite = <Input>(
  suite: PairwiseAgentEvalSuite<Input>,
  { describe, it }: VitestGlobals,
) => {
  const base = process.env.JUDGE_BASE_URL
  const candidate = process.env.JUDGE_CANDIDATE_URL
  if (!base || !candidate)
    throw new Error('Set JUDGE_BASE_URL and JUDGE_CANDIDATE_URL')
  for (const key of ['CLERK_SECRET_KEY', 'JUDGE_MODEL', 'BRAVE_API_KEY']) {
    if (!process.env[key]) throw new Error(`Set ${key}`)
  }

  describe(suite.name, () => {
    for (const theCase of suite.cases) {
      it(
        theCase.id,
        async (test) => {
          const run = async (arm: ArmName) => {
            const { ctx: armContext } = await createArmContext({
              arm,
              baseUrl: arm === 'base' ? base : candidate,
              mode: suite.mode,
              profile: suite.profile,
            })
            const ctx = {
              ...armContext,
              runAgent: async (
                ...args: Parameters<typeof armContext.runAgent>
              ) => {
                const result = await armContext.runAgent(...args)
                if (result.status !== 'completed' || result.artifact === null)
                  throw new Error('Agent run did not produce an artifact')
                return result
              },
            }
            await theCase.setup?.(ctx)
            return suite.run(theCase.input, ctx)
          }
          await checkPair(test, {
            base: () => run('base'),
            candidate: () => run('candidate'),
          })
        },
        70 * 60_000,
      )
    }
  })
}
