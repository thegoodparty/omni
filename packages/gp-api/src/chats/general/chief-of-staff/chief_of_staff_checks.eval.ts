import { AssertionCaseListSchema } from '@goodparty_org/contracts'
import {
  chatTurns,
  createPreviewContext,
  defineExpectedResultEvalSuite,
} from '@goodparty_org/judge'
import caseList from './chief_of_staff_checks.cases.json'

type ChiefOfStaffCheckInput = { turns: readonly string[] }

// chief_of_staff on assertions: each case is fictional turns plus plain
// statements a correct reply makes true, each judged alone against the
// transcript. Cases live in chief_of_staff_checks.cases.json so the case
// scout's batches can be appended there without editing code.
//
// Only `active` runs by default. `knownFailing` reproduces failures the agent
// still has, so running it in the PR guard would block every PR that reaches
// this suite. Set JUDGE_KNOWN_FAILING=1 to run it locally.
const { active, knownFailing } = AssertionCaseListSchema.parse(caseList)
const includeKnownFailing = process.env.JUDGE_KNOWN_FAILING === '1'

export default defineExpectedResultEvalSuite('chief_of_staff_checks', {
  run: async ({ turns }: ChiefOfStaffCheckInput, { annotate }) => {
    // Serve, bound to the same real position as the chief_of_staff suite so
    // the district resolves.
    const ctx = await createPreviewContext({
      mode: 'serve',
      annotate,
      profile: {
        positionId: 'Z2lkOi8vYmFsbG90LWZhY3RvcnkvUG9zaXRpb24vMTczMjcw',
      },
    })
    const transcript = await chatTurns(ctx, { scope: 'chief_of_staff', turns })
    // One "User: ...\nAssistant: ..." block per turn; a blank reply to any
    // turn is a failed attempt, not a reply to grade.
    const replies = transcript
      .split(/(?:^|\n\n)User: /)
      .filter(Boolean)
      .map((block) => block.split('\nAssistant: ')[1] ?? '')
    if (replies.length !== turns.length || replies.some((r) => !r.trim())) {
      throw new Error('the assistant gave a blank reply')
    }
    return transcript
  },
  cases: [...active, ...(includeKnownFailing ? knownFailing : [])].map(
    ({ id, turns, statements }) => ({
      id,
      input: { turns },
      check: ({ expectResult }) => {
        for (const statement of statements) expectResult(statement)
      },
    }),
  ),
})
