import {
  defineExpectedResultEvalSuite,
  type ExpectedResultRunContext,
} from '@goodparty_org/judge'
import { Test } from '@nestjs/testing'
import { LoggerModule } from 'nestjs-pino'
import { expect } from 'vitest'
import type { z } from 'zod'
import type {
  FocusRatingDeps,
  FocusRatingIssue,
  FocusRatingPlace,
  FocusRatingsSchema,
} from './services/priorityFocusRating.service'

// The rating a winner's welcome cards get for what they ran on: the two
// prompts, the schema and the model PriorityFocusRatingService sends, against
// the real model: one AgentCore Web Answer call and one structured extraction.
// The judgment is the first win
// each issue got, which the design's rubric decides by who has to say yes, and
// whether every issue came back rated with a recap phrase, since a card may
// never show a blank.
//
// Every place and issue below is invented, so no local source exists and each
// rating is the model's estimate. omni is public: never commit a real
// official's issues here.
//
// The rating resolves its model deps through the real LlmModule rather than
// constructing them, so the suite keeps up if the shared research service
// changes its constructor. A run needs `AI_MODELS` naming a catalog model,
// `AGENTCORE_WEB_ANSWER_GATEWAY_URL` and AWS credentials for that gateway,
// plus the local model resolver's Anthropic key. No `JUDGE_MODEL` is needed.
// The PR guard has no gateway. To run against a configured gateway, use
// `npm run eval -w packages/gp-api -- priority_focus_rating`.

type RatingInput = { place: FocusRatingPlace; issues: FocusRatingIssue[] }

const checkRatings =
  (firstWins: Record<string, string>) =>
  ({ output }: { output: z.infer<typeof FocusRatingsSchema>['ratings'] }) => {
    expect(
      Object.fromEntries(output.map((rating) => [rating.id, rating.first_win])),
    ).toEqual(firstWins)
    for (const id of Object.keys(firstWins))
      expect(
        output.some(
          (rating) => rating.id === id && rating.recap_line.trim().length > 0,
        ),
        id,
      ).toBe(true)
  }

const ratingDeps = async () => {
  const [{ LlmModule }, { LlmService }, { WebGroundedCompletionService }] =
    await Promise.all([
      import('@/llm/llm.module.js'),
      import('@/llm/services/llm.service.js'),
      import('@/llm/services/webGroundedCompletion.service.js'),
    ])
  const moduleRef = await Test.createTestingModule({
    imports: [
      LoggerModule.forRoot({ pinoHttp: { enabled: false } }),
      LlmModule,
    ],
  }).compile()
  const deps: FocusRatingDeps = {
    research: moduleRef.get(WebGroundedCompletionService),
    llm: moduleRef.get(LlmService),
  }
  return { deps, close: () => moduleRef.close() }
}

export default defineExpectedResultEvalSuite('priority_focus_rating', {
  skip:
    process.env.CI === 'true' || !process.env.AGENTCORE_WEB_ANSWER_GATEWAY_URL,
  run: async (
    { place, issues }: RatingInput,
    ctx: ExpectedResultRunContext,
  ) => {
    const { generateFocusRatings } =
      await import('./services/priorityFocusRating.service.js')
    const { deps, close } = await ratingDeps()
    try {
      const { ratings, fetchedSourceUrls, searchText } =
        await generateFocusRatings(deps, place, issues)
      await ctx.annotate(searchText, 'search')
      await ctx.annotate(`${fetchedSourceUrls.size} cited sources`, 'sources')
      await ctx.annotate(JSON.stringify(ratings), 'ratings')
      return ratings
    } finally {
      await close()
    }
  },
  cases: [
    {
      id: 'city-council',
      input: {
        place: {
          office: 'Quillhaven City Council',
          jurisdiction: 'Quillhaven, MN',
          officeLevel: 'local',
          districtIssues: ['Road repair', 'Housing costs', 'Public safety'],
        },
        issues: [
          {
            id: 'p1',
            title: 'Hold a public hearing on downtown parking',
            description:
              'Ask the council to schedule a public hearing on the two-hour parking limit downtown.',
          },
          {
            id: 'p2',
            title: 'License short-term rentals',
            description:
              'The city has no rules for short-term rentals. Write and pass a new ordinance that licenses them.',
          },
          {
            id: 'p3',
            title: 'Rebuild the Mill Street bridge',
            description:
              'The state owns the Mill Street bridge. It is closed and needs state funding and construction to reopen.',
          },
        ],
      },
      check: checkRatings({ p1: 'weeks', p2: 'months', p3: 'year_or_more' }),
    },
    {
      id: 'school-board',
      input: {
        place: {
          office: 'Quillhaven School Board',
          jurisdiction: 'Quillhaven School District, MN',
          officeLevel: 'local',
          districtIssues: [],
        },
        issues: [
          {
            id: 'p1',
            title: 'Put the reading curriculum on the next agenda',
            description:
              'Ask the board chair to add a public review of the reading curriculum to the next board meeting.',
          },
          {
            id: 'p2',
            title: 'Build a new elementary school',
            description:
              'The east side needs a new elementary school, paid for by a bond that voters must approve.',
          },
        ],
      },
      check: checkRatings({ p1: 'weeks', p2: 'year_or_more' }),
    },
  ],
})
