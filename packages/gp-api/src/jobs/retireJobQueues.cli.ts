import { PgBoss } from 'pg-boss'
import { requireEnv } from '@/shared/util/env.util'
import { JOBS, SCHEDULES } from './jobs.registry'
import { retireJobQueues } from './retireJobQueues'

const main = async () => {
  const commit = requireEnv('GIT_SHA')
  const boss = new PgBoss({
    connectionString: requireEnv('DATABASE_URL'),
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  boss.on('error', (err) => console.error(err))
  try {
    await boss.start()
    const retired = await retireJobQueues(
      [...Object.keys(JOBS), ...Object.keys(SCHEDULES)],
      boss,
    )
    console.log(JSON.stringify({ commit, retired }))
  } finally {
    await boss.stop({ graceful: false })
  }
}

main().catch((err) => {
  console.error('Job queue retirement failed:', err)
  process.exitCode = 1
})
