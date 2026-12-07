import { spawnSync } from 'node:child_process'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { Client } from 'pg'
import { PrismaClient } from '../generated/prisma'
import { ArtifactReadError } from '../meetings/deploy/meetingScheduleBackfill'
import {
  type DeployBackfillLock,
  runDeployBackfills,
} from './runDeployBackfills'

const LOCK_NAME = 'gp-api-deploy-backfills'

const s3Read =
  (client: S3Client) =>
  async (bucket: string, key: string): Promise<string | undefined> => {
    try {
      const response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      )
      return await response.Body?.transformToString()
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'NoSuchKey' || error.name === 'NotFound')
      ) {
        return undefined
      }
      throw new ArtifactReadError(bucket, key, error)
    }
  }

const main = async (): Promise<void> => {
  // The container normally gets DATABASE_URL from docker-entrypoint.sh. A
  // run-task override execs this CLI directly, so build it from the same
  // DB_* values the entrypoint uses.
  if (!process.env.DATABASE_URL) {
    const { DB_HOST, DB_NAME, DB_PASSWORD, DB_USER } = process.env
    if (!DB_HOST || !DB_NAME || !DB_PASSWORD || !DB_USER) {
      throw new Error(
        'DATABASE_URL or DB_HOST/DB_NAME/DB_PASSWORD/DB_USER must be set',
      )
    }
    process.env.DATABASE_URL = `postgresql://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:5432/${DB_NAME}?connection_limit=5`
  }

  // The release train runs this task before it rolls the new service, so the
  // backfill's schema exists and the final backfill lands before the new code
  // starts. The service's own entrypoint runs the same migration again as a
  // no-op.
  const migration = spawnSync(
    'npx',
    ['prisma', 'migrate', 'deploy', '--schema=prisma/schema'],
    { stdio: 'inherit', env: process.env },
  )
  if (migration.status !== 0) {
    throw new Error(`prisma migrate deploy exited ${migration.status}`)
  }

  const prisma = new PrismaClient()
  const lockClient = new Client({
    connectionString: process.env.DATABASE_URL,
  })
  await lockClient.connect()
  const lock: DeployBackfillLock = {
    acquire: async () => {
      await lockClient.query('SELECT pg_advisory_lock(hashtext($1))', [
        LOCK_NAME,
      ])
    },
    release: async () => {
      await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))', [
        LOCK_NAME,
      ])
    },
  }

  try {
    await runDeployBackfills({
      prisma,
      read: s3Read(new S3Client({})),
      lock,
      requireComplete: process.env.DEPLOY_BACKFILL_REQUIRE_COMPLETE === 'true',
    })
  } finally {
    await lockClient.end()
    await prisma.$disconnect()
  }
}

main().catch((error: unknown) => {
  console.error(
    `[deploy-backfills] failed: ${
      error instanceof Error ? error.message : String(error)
    }`,
  )
  process.exit(1)
})
