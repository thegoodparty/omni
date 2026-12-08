import {
  GetObjectCommand,
  NoSuchKey,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import { PrismaClient } from '../../generated/prisma'
import {
  isOrdinanceTocBackfillComplete,
  runOrdinanceTocBackfill,
} from './ordinanceTocBackfill'

export const runOrdinanceTocBackfillCli = async (
  mode: string | undefined,
  env: NodeJS.ProcessEnv,
  output: Pick<Console, 'info' | 'error'>,
): Promise<number> => {
  if (mode !== 'status' && mode !== 'reconcile') return 1
  let datasourceUrl = env.DATABASE_URL
  if (!datasourceUrl) {
    const { DB_HOST, DB_NAME, DB_PASSWORD, DB_USER } = env
    if (!DB_HOST || !DB_NAME || !DB_PASSWORD || !DB_USER) {
      output.error('ordinance_toc_missing_database_config')
      return 1
    }
    datasourceUrl = `postgresql://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:5432/${DB_NAME}?connection_limit=5`
  }

  const prisma = new PrismaClient({
    datasourceUrl,
    errorFormat: 'minimal',
    log: [],
  })
  const log = (message: string) => output.info(`[ordinance-toc] ${message}`)
  try {
    const complete = await isOrdinanceTocBackfillComplete(prisma)
    if (complete) {
      log('ordinance_toc_already_complete')
      return 0
    }
    if (mode === 'status') return 20

    const s3 = new S3Client({})
    try {
      const reconciled = await runOrdinanceTocBackfill(
        prisma,
        async (bucket, key) => {
          try {
            const response = await s3.send(
              new GetObjectCommand({ Bucket: bucket, Key: key }),
              { abortSignal: AbortSignal.timeout(15_000) },
            )
            return (await response.Body?.transformToString()) ?? ''
          } catch (error) {
            if (
              error instanceof NoSuchKey ||
              (error instanceof S3ServiceException && error.name === 'NotFound')
            ) {
              return undefined
            }
            throw error
          }
        },
        log,
      )
      return reconciled ? 0 : 1
    } finally {
      s3.destroy()
    }
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  setTimeout(() => {
    console.error('[ordinance-toc] timed_out')
    process.exit(1)
  }, 8 * 60_000).unref()

  void runOrdinanceTocBackfillCli(process.argv[2], process.env, console)
    .then((code) => {
      process.exitCode = code
    })
    .catch(() => {
      console.error('ordinance_toc_execution_failed')
      process.exitCode = 1
    })
}
