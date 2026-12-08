import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const [url] = process.argv.slice(2)
const { hostname, pathname, search, hash, protocol } = new URL(url)
assert.equal(protocol, 'postgresql:')
assert.equal(hostname, '127.0.0.1')
assert.equal(pathname, '/legacy_run_upgrade')
assert(!search && !hash, 'Use a disposable loopback database')

const client = new pg.Client({ connectionString: url })
const blocker = new pg.Client({ connectionString: url })
const readSql = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const detachment = '20261207235000_detach_legacy_run_guards'
const migrations = './schema/migrations'
const dropSql = await readSql(
  `${migrations}/20261208190000_drop_retired_experiment_run/migration.sql`,
)
const marker = '2026-12-07-legacy-run-preservation'

const assertSourceObjects = async (present) => {
  const { rows } = await client.query(`
    SELECT to_regclass('public.experiment_run') IS NOT NULL AS source,
           to_regtype('public."ExperimentRunStatus"') IS NOT NULL AS status,
           to_regprocedure('public.sync_runtime_compat_compliance_owner()') IS NOT NULL AS owner,
           to_regprocedure('staff_agent_history.preserve_legacy_runs()') IS NOT NULL AS preserve
  `)
  assert.deepEqual(rows, [
    { source: present, status: present, owner: present, preserve: present },
  ])
}

const preservedRows = async () => {
  const { rows } = await client.query(`
    SELECT
      (SELECT jsonb_agg(a ORDER BY run_id) FROM staff_agent_history.archived_run a) AS archive,
      (SELECT jsonb_agg(p ORDER BY run_id) FROM legacy_run_guard.protected_owner p) AS owners,
      (SELECT to_jsonb(b) FROM public.meeting_briefing b WHERE id = 'upgrade-briefing') AS briefing,
      (SELECT to_jsonb(l) FROM public.meeting_resource_location l WHERE id = 'upgrade-location') AS location,
      (SELECT to_jsonb(u) FROM public.user_agenda_upload u WHERE id = 'upgrade-upload') AS upload,
      (SELECT to_jsonb(o) FROM public.ordinance_code_record o WHERE id = 'upgrade-ordinance') AS ordinance
  `)
  return rows[0]
}

const rejectDrop = async (error) => {
  await assert.rejects(client.query(dropSql), error)
  await client.query('ROLLBACK')
  await assertSourceObjects(true)
}

try {
  await client.connect()
  await blocker.connect()
  const { rows } = await client.query(
    "SELECT to_regclass('public.organization') AS organization",
  )
  assert.equal(rows[0].organization, null, 'Use a fresh upgrade fixture DB')
  const dirs = await readdir(new URL(`${migrations}/`, import.meta.url))
  for (const dir of dirs.sort()) {
    if (dir >= detachment) break
    await client.query(await readSql(`${migrations}/${dir}/migration.sql`))
  }
  await client.query(await readSql('./legacy-run-upgrade.fixture.sql'))
  await client.query(await readSql(`${migrations}/${detachment}/migration.sql`))

  for (const fixture of [
    'runtime-compatibility-guards.test.sql',
    'legacy-run-preservation.test.sql',
  ]) {
    execFileSync(
      'psql',
      [
        url,
        '-Xq',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        fileURLToPath(new URL(fixture, import.meta.url)),
      ],
      { stdio: 'inherit' },
    )
  }
  await rejectDrop(/without the legacy preservation marker/)
  await client.query('SELECT staff_agent_history.preserve_legacy_runs()')
  const before = await preservedRows()
  assert.equal(before.archive.length, 15)
  for (const table of ['briefing', 'location', 'upload']) {
    assert.equal(before[table].experiment_run_id, 'upgrade-briefing-run')
  }
  assert.equal(before.ordinance.experiment_run_id, 'upgrade-ordinance-run')
  assert.equal(before.ordinance.toc_source_run_id, 'upgrade-ordinance-run')
  assert.deepEqual(
    before.owners.map((row) => [row.run_id, row.organization_slug]),
    [
      ['compat-field-analysis', 'upgrade-first'],
      ['compat-opponent', 'upgrade-first'],
      ['compat-opportunities', 'upgrade-second'],
      ['compat-opposition', 'upgrade-first'],
      ['compat-standout-action', 'upgrade-second'],
      ['compat-summary', 'upgrade-second'],
    ],
  )

  const fixtureRun = "WHERE run_id = 'upgrade-briefing-run'"
  for (const status of ['RUNNING', 'QUEUED', 'AWAITING_RESUME', 'COMPLETED']) {
    await client.query(
      `UPDATE public.experiment_run SET status = $1 ${fixtureRun}`,
      [status],
    )
    await client.query(
      `UPDATE staff_agent_history.archived_run SET status = $1 ${fixtureRun}`,
      [status],
    )
    if (status !== 'COMPLETED') await rejectDrop(/while legacy runs are active/)
  }
  await client.query(
    `UPDATE staff_agent_history.archived_run SET params = '{}' ${fixtureRun}`,
  )
  await rejectDrop(/source and private archive differ/)
  await client.query(
    `UPDATE staff_agent_history.archived_run SET params = '{"fixture":true}' ${fixtureRun}`,
  )

  await client.query(
    `UPDATE staff_agent_history.archived_run SET run_id = 'extra-archive-row' ${fixtureRun}`,
  )
  await rejectDrop(/source and private archive differ/)
  await client.query(
    `UPDATE staff_agent_history.archived_run SET run_id = 'upgrade-briefing-run' WHERE run_id = 'extra-archive-row'`,
  )

  await client.query(
    'CREATE VIEW public.unexpected_legacy_view AS SELECT run_id FROM public.experiment_run',
  )
  await rejectDrop({ code: '2BP01' })
  await client.query('DROP VIEW public.unexpected_legacy_view')
  await client.query(`CREATE FUNCTION public.untracked_legacy_reader() RETURNS bigint
    LANGUAGE sql AS $$ SELECT count(*) FROM public.experiment_run $$`)
  await rejectDrop(/unexpected trigger, publication, or routine/)
  await client.query('DROP FUNCTION public.untracked_legacy_reader()')
  for (const target of [
    'TABLE public.experiment_run',
    'TABLES IN SCHEMA public',
  ]) {
    await client.query(
      `CREATE PUBLICATION unexpected_legacy_publication FOR ${target}`,
    )
    await rejectDrop(/unexpected trigger, publication, or routine/)
    await client.query('DROP PUBLICATION unexpected_legacy_publication')
  }
  await client.query(`CREATE TRIGGER unexpected_legacy_trigger BEFORE INSERT ON public.experiment_run
    FOR EACH ROW EXECUTE FUNCTION public.guard_runtime_compat_dispatch()`)
  await rejectDrop(/unexpected trigger, publication, or routine/)
  await client.query(
    'DROP TRIGGER unexpected_legacy_trigger ON public.experiment_run',
  )

  for (const table of [
    'public.experiment_run',
    'staff_agent_history.archived_run',
    'public.deploy_backfill',
  ]) {
    await blocker.query(`BEGIN; LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`)
    await rejectDrop({ code: '55P03' })
    await blocker.query('ROLLBACK')
  }

  await client.query(dropSql)
  await assertSourceObjects(false)
  assert.deepEqual(await preservedRows(), before)
  const applied = await client.query(
    'SELECT 1 FROM public.deploy_backfill WHERE name = $1',
    [marker],
  )
  assert.equal(applied.rowCount, 1)
  console.log(
    'Populated upgrade preserved archive, provenance, and protected owners; all refusals rolled back',
  )
} finally {
  await Promise.all([client.end(), blocker.end()])
}
