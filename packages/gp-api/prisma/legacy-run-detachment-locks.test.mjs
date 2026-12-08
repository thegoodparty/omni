import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'

const [url, order] = process.argv.slice(2)
assert(
  url && ['finalize', 'briefing', 'organization'].includes(order),
  'Usage: node legacy-run-detachment-locks.test.mjs <disposable-local-pre-migration-url> <finalize|briefing|organization>',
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
  statement_timeout: 35_000,
})
const updateUpload =
  'UPDATE public.user_agenda_upload SET updated_at = now() WHERE false'
const firstStatements = {
  finalize: updateUpload,
  briefing: `
    UPDATE public.meeting_briefing SET updated_at = now() WHERE false;
    SELECT id FROM public.agent_run WHERE false FOR KEY SHARE;
  `,
  organization: `
    SELECT slug FROM public.organization WHERE slug = 'lock-check-org';
    SAVEPOINT before_org_row_lock;
    SELECT slug FROM public.organization WHERE slug = 'lock-check-org' FOR UPDATE;
  `,
}[order]

const startWriter = () =>
  writer.query(`
  BEGIN;
  SET LOCAL lock_timeout = '500ms';
  SET LOCAL stats_fetch_consistency = 'none';
  ${firstStatements};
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
    assert(elapsed >= 24_900, `Lock retries stopped after only ${elapsed} ms`)
    await migration.query('ROLLBACK')
    await writer.query('ROLLBACK')
    await assertDetachment(false)
    console.log(
      `Exhausted retries after ${elapsed} ms (55P03); migration left no changes`,
    )
  }

  if (order === 'organization') {
    await writer.query(`
      BEGIN;
      SET LOCAL app.compat_dispatch = 'on';
      WITH owner AS (
        INSERT INTO public."user" (email, updated_at)
        VALUES ('lock-check@example.invalid', now()) RETURNING id
      )
      INSERT INTO public.organization (slug, owner_id)
        SELECT 'lock-check-org', id FROM owner;
      INSERT INTO public.campaign (slug, organization_slug, user_id, updated_at)
        SELECT slug, slug, owner_id, now() FROM public.organization
        WHERE slug = 'lock-check-org';
      INSERT INTO public.experiment_run (run_id, organization_slug, experiment_type, status, updated_at)
        VALUES ('lock-check-run', 'lock-check-org', 'opposition_research', 'COMPLETED', now());
      INSERT INTO public.campaign_strategy (campaign_id, race_id, opposition_run_id, updated_at)
        SELECT id, 'lock-check-race', 'lock-check-run', now() FROM public.campaign
        WHERE slug = 'lock-check-org';
      COMMIT;
    `)
  }

  const writerResults = await startWriter()
  if (order === 'organization') assert.equal(writerResults.at(-1).rowCount, 1)
  const started = performance.now()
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

  if (order === 'organization') {
    // Keep the ordinary SELECT's ACCESS SHARE lock while releasing FOR UPDATE.
    await writer.query('ROLLBACK TO SAVEPOINT before_org_row_lock')
    assert.ifError(await applying)
    await writer.query('COMMIT')
    const { rows } = await writer.query(`
      SELECT organization_slug FROM legacy_run_guard.protected_owner
      WHERE run_id = 'lock-check-run'
    `)
    assert.deepEqual(rows, [{ organization_slug: 'lock-check-org' }])
  } else {
    await writer.query(
      order === 'finalize'
        ? "INSERT INTO public.agent_run (id) SELECT 'lock-check' WHERE false"
        : updateUpload,
    )
    await writer.query('COMMIT')
    assert.ifError(await applying)
  }
  await assertDetachment(true)
  console.log(
    `${order}: failed batch released its locks; migration committed on retry (${Math.round(performance.now() - started)} ms)`,
  )
} finally {
  await Promise.all([writer.end(), migration.end()])
}
