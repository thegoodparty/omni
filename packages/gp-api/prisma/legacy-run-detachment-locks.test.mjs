import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'

const [url, order] = process.argv.slice(2)
assert(
  url && (order === 'finalize' || order === 'briefing'),
  'Usage: node legacy-run-detachment-locks.test.mjs <disposable-local-pre-migration-url> <finalize|briefing>',
)
const writer = new pg.Client({ connectionString: url })
assert.equal(writer.host, '127.0.0.1', 'Use a disposable loopback database')
const sql = await readFile(
  new URL(
    './schema/migrations/20261207235000_detach_legacy_run_guards/migration.sql',
    import.meta.url,
  ),
  'utf8',
)
const migration = new pg.Client({
  connectionString: url,
  statement_timeout: 15_000,
})
const updateUpload =
  'UPDATE public.user_agenda_upload SET updated_at = now() WHERE false'

const startWriter = () =>
  writer.query(`
  BEGIN;
  SET LOCAL lock_timeout = '500ms';
  SET LOCAL stats_fetch_consistency = 'none';
  ${
    order === 'finalize'
      ? updateUpload
      : `
    UPDATE public.meeting_briefing SET updated_at = now() WHERE false;
    SELECT id FROM public.agent_run WHERE false FOR KEY SHARE;
  `
  };
`)

const assertDetachment = async (applied) => {
  const {
    rows: [state],
  } = await writer.query(`
    SELECT to_regclass('legacy_run_guard.protected_owner') IS NOT NULL AS projection,
      (SELECT count(*)::int FROM pg_constraint
        WHERE conname IN ('meeting_briefing_experiment_run_id_fkey',
          'meeting_resource_location_experiment_run_id_fkey', 'user_agenda_upload_experiment_run_id_fkey',
          'ordinance_code_record_experiment_run_id_fkey')) AS old_fks
  `)
  assert.deepEqual(state, { projection: applied, old_fks: applied ? 0 : 4 })
}

try {
  await writer.connect()
  await migration.connect()
  await assertDetachment(false)

  if (order === 'finalize') {
    await startWriter()
    const start = performance.now()
    await assert.rejects(migration.query(sql), {
      code: '55P03',
      message: /user_agenda_upload/,
    })
    const elapsed = Math.round(performance.now() - start)
    assert(elapsed >= 4_900, `Lock retries stopped after only ${elapsed} ms`)
    await migration.query('ROLLBACK')
    await writer.query('ROLLBACK')
    await assertDetachment(false)
    console.log(
      `Exhausted retries after ${elapsed} ms (55P03); migration left no changes`,
    )
  }

  await startWriter()
  const applying = migration.query(sql).then(
    () => null,
    (error) => error,
  )
  const deadline = performance.now() + 3_000
  let released = false
  while (performance.now() < deadline) {
    const {
      rows: [state],
    } = await writer.query(
      `
      SELECT a.wait_event = 'PgSleep' AS retrying,
        NOT EXISTS (
          SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
          WHERE l.pid = a.pid AND l.locktype = 'relation'
            AND c.relnamespace IN ('public'::regnamespace, to_regnamespace('legacy_run_guard'))
        ) AS released
      FROM pg_stat_activity a WHERE a.pid = $1
    `,
      [migration.processID],
    )
    if (state.retrying && state.released) {
      released = true
      break
    }
    await sleep(10)
  }
  assert(
    released,
    'Expected backoff with no relation locks from the failed batch',
  )

  await writer.query(
    order === 'finalize'
      ? "INSERT INTO public.agent_run (id) SELECT 'lock-check' WHERE false"
      : updateUpload,
  )
  await writer.query('COMMIT')
  assert.ifError(await applying)
  await assertDetachment(true)
  console.log(
    `${order}: failed batch released its locks, writer committed, migration committed on retry`,
  )
} finally {
  await Promise.all([writer.end(), migration.end()])
}
