import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { expect, it } from 'vitest'
import { testPostgresUri } from '../src/test-postgres'

const runProbe = (primary: URL, election: string) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/check-db-credentials.ts'],
    {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        DATABASE_URL: primary.href,
        DB_HOST: primary.hostname,
        DB_USER: primary.username,
        DB_NAME: primary.pathname.slice(1),
        ELECTION_DATABASE_URL: election,
      },
      encoding: 'utf8',
      timeout: 35_000,
    },
  )
  return { status, stdout, stderr }
}

it('tests fresh credentials even when an existing session still works', async () => {
  const baseUri = await testPostgresUri()
  const role = `credential_probe_${randomUUID().replaceAll('-', '')}`
  const password = 'synthetic-valid-password'
  const valid = new URL(baseUri)
  valid.username = role
  valid.password = password
  const invalid = new URL(valid)
  invalid.password = 'synthetic-invalid-candidate-password'

  const admin = new Client({ connectionString: baseUri })
  await admin.connect()
  try {
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`)
    const existing = new Client({ connectionString: valid.href })
    try {
      await existing.connect()
      expect(runProbe(valid, valid.href)).toEqual({
        status: 0,
        stdout:
          'DB credential check: primary passed\n' +
          'DB credential check: election passed\n',
        stderr: '',
      })

      expect(runProbe(invalid, valid.href)).toEqual({
        status: 1,
        stdout: 'DB credential check: election passed\n',
        stderr: 'DB credential check: primary connection or identity failed\n',
      })
      expect(runProbe(valid, invalid.href)).toEqual({
        status: 1,
        stdout: 'DB credential check: primary passed\n',
        stderr: 'DB credential check: election connection or identity failed\n',
      })
      expect((await existing.query('SELECT 1')).rowCount).toBe(1)
    } finally {
      await existing.end()
      await admin.query(`DROP ROLE ${role}`)
    }
  } finally {
    await admin.end()
  }
})

it('redacts the invalid URL from a configuration error', () => {
  const primary = new URL('postgresql://127.0.0.1/postgres')
  const election = 'postgresql://probe:synthetic-malformed-password@['

  expect(runProbe(primary, election)).toEqual({
    status: 1,
    stdout: '',
    stderr:
      'DB credential check: primary could not start\n' +
      'DB credential check: election could not start\n',
  })
})
