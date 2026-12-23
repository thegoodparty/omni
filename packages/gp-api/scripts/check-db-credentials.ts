import { spawnSync } from 'node:child_process'

const checkDatabase = (
  label: string,
  envKey: 'DATABASE_URL' | 'ELECTION_DATABASE_URL',
  schema: string,
): boolean => {
  try {
    const url = new URL(process.env[envKey] ?? '')
    const user = decodeURIComponent(url.username)
    const database = decodeURIComponent(url.pathname.slice(1))
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      !user ||
      !url.password ||
      !database ||
      url.hash ||
      url.searchParams.has('host') ||
      (envKey === 'DATABASE_URL' &&
        (url.hostname !== process.env.DB_HOST ||
          user !== process.env.DB_USER ||
          database !== process.env.DB_NAME))
    ) {
      throw new Error('Invalid database configuration')
    }

    // Prisma's schema engine opens a direct connection but creates the selected
    // schema if missing. Use the built-in catalog to avoid that write path.
    url.searchParams.set('schema', 'pg_catalog')
    const userHex = Buffer.from(user).toString('hex')
    const databaseHex = Buffer.from(database).toString('hex')
    const result = spawnSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'db',
        'execute',
        '--stdin',
        '--schema',
        schema,
      ],
      {
        env: { ...process.env, [envKey]: url.toString() },
        input: `BEGIN READ ONLY;
SELECT 1 / ((
  session_user::text = convert_from(decode('${userHex}', 'hex'), 'UTF8') AND
  current_database()::text = convert_from(decode('${databaseHex}', 'hex'), 'UTF8')
)::int);
ROLLBACK;`,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 15_000,
        killSignal: 'SIGKILL',
      },
    )

    if (result.status === 0) {
      console.log(`DB credential check: ${label} passed`)
      return true
    }

    console.error(`DB credential check: ${label} connection or identity failed`)
    return false
  } catch {
    // URL and driver errors can contain credentials.
    console.error(`DB credential check: ${label} could not start`)
    return false
  }
}

const primaryOk = checkDatabase('primary', 'DATABASE_URL', 'prisma/schema')
const electionOk = checkDatabase(
  'election',
  'ELECTION_DATABASE_URL',
  'prisma-election/schema',
)
process.exitCode = primaryOk && electionOk ? 0 : 1
