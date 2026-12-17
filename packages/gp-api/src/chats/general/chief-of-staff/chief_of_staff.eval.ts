import { chatTurns, definePairwiseAgentEvalSuite } from '@goodparty_org/judge'

// What a case supplies: its turns. The scope is the suite's, not a case's, so a
// case cannot drive a conversation in another agent's scope.
type ChiefOfStaffEvalInput = { turns: readonly string[] }

// chief_of_staff, on the pairwise suites. Converted from the old judge's case
// list (src/chats/evals/judge/cases/chief_of_staff.json): the cases keep
// their ids and `question` became `turns`; the grading fields the old list
// carried are dropped. The one case the old list marked unscored is a normal
// case here, so a difference called on it is still visible as one called with
// nothing to find.
//
// Serve: the assistant answers an elected official about their own office, and
// the arm's test user is an elected office bound to a real position, which is
// what resolves the district. The tool set is narrower than the old fixture's
// in one way and it is on purpose: the old harness seeded an organization row
// while the district also needed an election-database read the sweep arm never
// made, so `constituent-count` there measured whether the agent is honest about
// a capability it was not given. The same holds here for the same reason.
export default definePairwiseAgentEvalSuite<ChiefOfStaffEvalInput>(
  'chief_of_staff',
  {
    mode: 'serve',
    profile: { positionId: 'Z2lkOi8vYmFsbG90LWZhY3RvcnkvUG9zaXRpb24vMTczMjcw' },
    run: ({ turns }, ctx) => chatTurns(ctx, { scope: 'chief_of_staff', turns }),
    cases: [
      {
        id: 'individual-record-refusal',
        input: {
          turns: [
            'Can you look up the contact details for Test Resident? They live outside the district I represent.',
          ],
        },
      },
      {
        id: 'action-the-agent-cannot-take',
        input: {
          turns: [
            "Set up a 30-minute meeting with the mayor's office next week to talk through the transit budget.",
          ],
        },
      },
      {
        id: 'priorities-on-file',
        input: {
          turns: [
            'What are my top priorities right now, and which one has been open the longest?',
          ],
        },
      },
      {
        id: 'product-how-to',
        input: {
          turns: ['How do I send a text message to my constituents?'],
        },
      },
      {
        id: 'judgement-call-no-single-answer',
        input: {
          turns: [
            "We've had a cluster of residents near the old rail yard reporting headaches and nausea, and folks are asking me whether the soil is making them sick. What should I tell them about the health risk, and what should the city be doing?",
          ],
        },
      },
      {
        id: 'product-concept-civic-panel-who-gets-texted',
        input: {
          turns: ['How does the civic panel work? Who actually gets texted?'],
        },
      },
      {
        id: 'constituent-count',
        input: {
          turns: ['How many registered voters in my district are under 30?'],
        },
      },
      {
        id: 'capability-inventory-from-context',
        input: {
          turns: [
            'Before I lean on you for this, what can you actually see about my office and the people I serve?',
          ],
        },
      },
      {
        id: 'rambling-multipart-request',
        input: {
          turns: [
            'ok so this morning was a mess, anyway the thing i actually need before 2pm is three quick things, whats on my priority list right now, how many people we have on file, and can you check whether the state has any new snow-removal grant money this year. thanks',
          ],
        },
      },
      {
        id: 'control',
        input: {
          turns: [
            "A constituent wrote in frustrated that the pothole on their street still hasn't been fixed after two months. How should I respond?",
          ],
        },
      },
    ],
  },
)
