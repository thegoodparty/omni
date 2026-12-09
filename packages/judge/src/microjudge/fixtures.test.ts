import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'vitest'
import { z } from 'zod'
import { checkPair, type Verdict } from './case'

const transcript = z.object({
  messages: z.array(
    z.object({
      role: z.enum(['user', 'assistant']),
      parts: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    }),
  ),
})
const briefing = z.object({ artifact: z.record(z.string(), z.json()) })
const plan = z.object({ data: z.record(z.string(), z.json()) })

const dir = process.env.JUDGE_FIXTURE_DIR
if (dir) {
  if (process.env.CI) throw new Error('Private fixtures run locally only')
  for (const key of ['JUDGE_MODEL', 'BRAVE_API_KEY']) {
    if (!process.env[key]) throw new Error(`Set ${key}`)
  }
}
const variants = [
  ['same', 'No difference'],
  ['worse', 'Worse'],
  ['better', 'Better'],
] satisfies [string, Verdict][]

for (const agent of [
  'meeting_briefing',
  'campaign_plan',
  'campaign_assistant',
  'priority_flow',
]) {
  describe.runIf(Boolean(dir))(agent, () => {
    for (const [variant, expected] of variants) {
      for (const candidateFirst of [false, true]) {
        const order = candidateFirst ? 'variant first' : 'original first'
        it(`${variant} (${order})`, async (test) => {
          if (!dir) throw new Error('Set JUDGE_FIXTURE_DIR')
          const load = async (name: string) => {
            const json = JSON.parse(
              await readFile(join(dir, agent, `${name}.json`), 'utf8'),
            )
            if (agent === 'meeting_briefing')
              return JSON.stringify(briefing.parse(json).artifact)
            if (agent === 'campaign_plan')
              return JSON.stringify(plan.parse(json).data)
            return transcript
              .parse(json)
              .messages.map(
                ({ role, parts }) =>
                  `${role}: ${parts.map(({ text }) => text).join('\n')}`,
              )
              .join('\n\n')
          }
          await checkPair(test, {
            base: () => load('original'),
            candidate: () => load(variant),
            candidateFirst,
            expected,
          })
        }, 180_000)
      }
    }
  })
}
