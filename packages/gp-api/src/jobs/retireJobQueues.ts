import type { PgBoss } from 'pg-boss'
import { deadLetterQueue } from './jobs.service'

export const retireJobQueues = async (
  registryNames: readonly string[],
  boss: Pick<PgBoss, 'getQueues' | 'deleteQueue'>,
): Promise<string[]> => {
  const declared = new Set(
    registryNames.flatMap((name) => [name, deadLetterQueue(name)]),
  )
  const retired: string[] = []
  const limit = 1_000
  let after: string | undefined
  while (true) {
    const queues = await boss.getQueues(undefined, { limit, after })
    for (const { name } of queues) {
      if (!name.startsWith('__pgboss__') && !declared.has(name)) {
        retired.push(name)
      }
    }
    if (queues.length < limit) break
    after = queues.at(-1)?.name
  }

  for (const name of retired.filter((name) => !name.endsWith('-dlq'))) {
    await boss.deleteQueue(name)
  }
  for (const name of retired.filter((name) => name.endsWith('-dlq'))) {
    await boss.deleteQueue(name)
  }
  return retired
}
