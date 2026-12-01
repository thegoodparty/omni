/**
 * Create the HubSpot Office Holder records the app never synced.
 *
 * The app upserts an Office Holder on every elected office write
 * (`CrmOfficeHolderService.syncElectedOffice`), which went live in prod in
 * October 2026. Offices onboarded before that, and not written since, have no
 * record, so the data platform's Office Holder load misses them. This runs the
 * app's own sync once over the offices that are missing, in batches.
 *
 * An office that already has a record is skipped and never written. These
 * offices finished onboarding, and from that point the data platform owns the
 * seat fields (`name`, `status`, position, state, party, term dates) — see the
 * comment in `upsertOfficeHolder`. `sendSeatFields: true` goes to the missing
 * ones only, because without it a new record is created with none of them.
 *
 * Candidates are every elected office with a user, or the ids `--ids` names.
 * The sync applies the prepared-office, test-user and test-mode skips itself;
 * they are reported here through those same predicates, never re-implemented.
 *
 * Idempotent: the HubSpot existence check runs on every invocation, so a
 * second run creates only what is still missing.
 *
 * Compiled with the app, like `content/syncContent.cli.ts`, so it runs in the
 * deployed image with the task role and the task definition's environment and
 * secrets. It cannot run from a laptop: prod is the only environment whose
 * sync config is set, and it is the only environment this may write.
 *
 *   node dist/electedOffice/backfillOfficeHolders.cli.js              # dry run
 *   node dist/electedOffice/backfillOfficeHolders.cli.js --apply --limit 5
 *   node dist/electedOffice/backfillOfficeHolders.cli.js --apply
 *
 * Running it in prod is an `aws ecs run-task` against the prod task definition
 * with a container command override; the PR body carries the commands.
 */
import '../configrc'

import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { BatchReadInputSimplePublicObjectId } from '@hubspot/api-client/lib/codegen/crm/objects/models/BatchReadInputSimplePublicObjectId'
import pMap from 'p-map'
import { HubspotService } from '@/crm/hubspot.service'
import { ElectionsModule } from '@/elections/elections.module'
import type { ElectedOfficeWinSource } from '@/generated/prisma'
import { Prisma } from '@/generated/prisma'
import { loggerModule } from '@/observability/logging/logger-module'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { PrismaModule } from '@/prisma/prisma.module'
import { PrismaService } from '@/prisma/prisma.service'
import { isTestUser } from '@/users/util/users.util'
import {
  CrmOfficeHolderService,
  getOfficeHolderConfig,
  OFFICE_HOLDER_ID_PROPERTY,
  type OfficeHolderConfig,
} from './services/crmOfficeHolder.service'
import { isPreparedOffice } from './util/electedOffice.util'

// HubSpot's batch endpoints take 100 inputs.
const BATCH_READ_SIZE = 100
// The same pacing as the winOfficeSync queue, for HubSpot's rate limit.
const CONCURRENCY = 3
const PREVIEW_IDS = 10

const SYNC_ENV_VARS = [
  'HUBSPOT_TOKEN',
  'HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED',
  'HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID',
  'HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID',
  'HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID',
]

/**
 * The sync skips silently when it is off or unconfigured, so a run in the
 * wrong environment would otherwise report success having created nothing.
 */
export const requireOfficeHolderSyncConfig = (
  env: NodeJS.ProcessEnv = process.env,
): OfficeHolderConfig => {
  const config = getOfficeHolderConfig(env)
  if (config && env.HUBSPOT_TOKEN) return config
  const unset = SYNC_ENV_VARS.filter((name) => !env[name])
  throw new Error(
    'The HubSpot Office Holder sync is not configured in this environment, ' +
      'so it would skip every office and this run would look like a success. ' +
      (unset.length > 0
        ? `Unset: ${unset.join(', ')}. `
        : 'Every variable is set but unusable: the flag must be exactly ' +
          '"true" and both association type ids must be integers. ') +
      'The sync is prod only.',
  )
}

export interface BackfillArgs {
  apply: boolean
  ids: string[] | null
  limit: number | null
}

/**
 * The connection string the container's own boot path builds in
 * `deploy/docker-entrypoint.sh`. A `run-task` command override skips that
 * shell, so it never sets `DATABASE_URL`, and Prisma needs it before the first
 * query. The password arrives through the task definition's secret injection,
 * so this reads it from the environment rather than the command line, where it
 * would land in the task's API record.
 */
export const resolveDatabaseUrl = (
  env: NodeJS.ProcessEnv = process.env,
): string => {
  if (env.DATABASE_URL) return env.DATABASE_URL
  const { DB_USER, DB_PASSWORD, DB_HOST, DB_NAME } = env
  if (!DB_USER || !DB_PASSWORD || !DB_HOST || !DB_NAME) {
    throw new Error(
      'Neither DATABASE_URL nor the DB_USER, DB_PASSWORD, DB_HOST and ' +
        'DB_NAME the deployed task carries are set, so there is no database ' +
        'to read.',
    )
  }
  return (
    `postgresql://${encodeURIComponent(DB_USER)}:` +
    `${encodeURIComponent(DB_PASSWORD)}@${DB_HOST}:5432/${DB_NAME}`
  )
}

const USAGE = `Usage:
  node dist/electedOffice/backfillOfficeHolders.cli.js [options]

Options:
  --apply        Create the missing Office Holders. Without it nothing is
                 written: the run prints its counts and stops.
  --limit <n>    Create at most n of them.
  --ids <list>   Comma-separated elected office ids. Default: every elected
                 office with a user.`

export const parseArgs = (argv: string[]): BackfillArgs => {
  const args: BackfillArgs = { apply: false, ids: null, limit: null }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    const valueOf = (): string => {
      const value = argv[++index]
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value.\n\n${USAGE}`)
      }
      return value
    }

    switch (arg) {
      case '--apply':
        args.apply = true
        break
      case '--limit': {
        const raw = valueOf()
        const limit = Number(raw)
        if (!Number.isSafeInteger(limit) || limit < 1) {
          throw new Error(`--limit takes a positive integer, got ${raw}.`)
        }
        args.limit = limit
        break
      }
      case '--ids': {
        const ids = valueOf()
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
        if (ids.length === 0) {
          throw new Error(`--ids needs at least one id.\n\n${USAGE}`)
        }
        args.ids = ids
        break
      }
      default:
        throw new Error(`Unrecognized option: ${arg}.\n\n${USAGE}`)
    }
  }

  return args
}

const chunk = <T>(items: T[], size: number): T[][] => {
  const batches: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size))
  }
  return batches
}

// ── HubSpot reads ───────────────────────────────────────────────────────────

export type OfficeHolderBatchReadResult = {
  results: { properties: Record<string, string | null> }[]
  errors?: { category: string; message: string }[]
}

/** One HubSpot batch read of Office Holder records, by the office id property. */
export type OfficeHolderBatchReader = (
  objectTypeId: string,
  body: BatchReadInputSimplePublicObjectId,
) => Promise<OfficeHolderBatchReadResult>

/**
 * HubSpot reports an `idProperty` value with no matching record as this error,
 * which is the expected answer for every office this script exists to create.
 * Everything else in `errors` is a real failure.
 */
export const OBJECT_NOT_FOUND = 'OBJECT_NOT_FOUND'

/** The app's own client, through the same shape the service upserts with. */
export const createHubspotBatchReader =
  (hubspot: HubspotService): OfficeHolderBatchReader =>
  async (objectTypeId, body) => {
    const response = await hubspot.client.crm.objects.batchApi.read(
      objectTypeId,
      body,
    )
    // A partly rejected batch comes back as a 207 with an `errors` body, which
    // the SDK resolves rather than throws.
    return 'errors' in response && response.errors?.length
      ? {
          results: response.results,
          errors: response.errors.map(({ category, message }) => ({
            category,
            message,
          })),
        }
      : { results: response.results }
  }

/**
 * Which of these offices already have an Office Holder record.
 *
 * Two answers mean "this office has no record": the batch simply omits it (a
 * 200), or the batch reports it as `OBJECT_NOT_FOUND` (a 207). HubSpot does the
 * second when the ids are given as `idProperty` values, and a whole batch of
 * them can come back as a 404, which `read` throws. All three are the ordinary
 * case here, since a missing record is what this script is looking for.
 *
 * Any other error in the batch is refused rather than read as "none of these
 * exist": HubSpot's upsert matches on this same property, so an office this
 * read could not see would have the data platform's seat fields overwritten by
 * the write that follows. A 404 naming a different problem is refused for the
 * same reason.
 */
export const findExistingOfficeHolderIds = async (
  read: OfficeHolderBatchReader,
  objectTypeId: string,
  officeIds: string[],
): Promise<Set<string>> => {
  const existing = new Set<string>()
  if (officeIds.length === 0) return existing

  for (const batch of chunk(officeIds, BATCH_READ_SIZE)) {
    let page: OfficeHolderBatchReadResult
    try {
      page = await read(objectTypeId, {
        inputs: batch.map((id) => ({ id })),
        properties: [OFFICE_HOLDER_ID_PROPERTY],
        propertiesWithHistory: [],
        idProperty: OFFICE_HOLDER_ID_PROPERTY,
      })
    } catch (error) {
      // A batch of nothing but missing ids answers 404, which the SDK throws.
      // A different 404 is a problem with the request, not an absence.
      if (isNotFound(error)) continue
      throw error
    }
    const { results, errors } = page
    const failed = errors?.filter(
      ({ category }) => category !== OBJECT_NOT_FOUND,
    )
    if (failed?.length) {
      throw new Error(
        `HubSpot's Office Holder batch read reported ${failed.length} ` +
          `error(s): ${failed.map(({ message }) => message).join('; ')}. ` +
          'Nothing was written, because an office this read could not see ' +
          "would be overwritten with the app's seat fields.",
      )
    }
    const requested = new Set(batch)
    for (const { properties } of results) {
      const officeId = properties[OFFICE_HOLDER_ID_PROPERTY]
      if (officeId && requested.has(officeId)) existing.add(officeId)
    }
  }

  return existing
}

const isNotFound = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 404 &&
  'body' in error &&
  typeof error.body === 'object' &&
  error.body !== null &&
  'category' in error.body &&
  error.body.category === OBJECT_NOT_FOUND

// ── Candidates ──────────────────────────────────────────────────────────────

export type CandidateOffice = {
  id: string
  userEmail: string | null
  testModeCreatedAt: Date | null
  winSource: ElectedOfficeWinSource | null
  onboardingCompletedAt: Date | null
}

export type CandidateSource = (
  ids: string[] | null,
) => Promise<CandidateOffice[]>

export const createCandidateSource =
  (prisma: PrismaService): CandidateSource =>
  async (ids) => {
    const offices = await prisma.electedOffice.findMany({
      where: {
        user: { isNot: null },
        ...(ids ? { id: { in: ids } } : {}),
      },
      select: {
        id: true,
        winSource: true,
        onboardingCompletedAt: true,
        user: { select: { email: true } },
        organization: { select: { testModeCreatedAt: true } },
      },
      orderBy: { id: Prisma.SortOrder.asc },
    })
    return offices.map((office) => ({
      id: office.id,
      userEmail: office.user?.email ?? null,
      testModeCreatedAt: office.organization.testModeCreatedAt,
      winSource: office.winSource,
      onboardingCompletedAt: office.onboardingCompletedAt,
    }))
  }

/**
 * The sync's own skips, in the order it applies them, through the predicates it
 * uses. This only labels an office for the report; it never decides whether the
 * office is handed to the sync, so a rule changing there cannot make an office
 * here silently unwritten.
 */
export const syncSkipReason = (office: CandidateOffice): string | null => {
  if (office.userEmail === null) return 'no user'
  if (isPreparedOffice(office)) return 'prepared office'
  if (isTestUser({ email: office.userEmail })) return 'test user'
  if (office.testModeCreatedAt) return 'test-mode organization'
  return null
}

// ── The run ────────────────────────────────────────────────────────────────

export interface OfficeHolderSync {
  syncElectedOffice(
    officeId: string,
    options: { sendSeatFields: boolean },
  ): Promise<void>
}

/**
 * The sync with `sendSeatFields: true`, which every office this script writes
 * needs: they finished onboarding, so the flag is the only way the seat fields
 * are sent at all, and a missing record would otherwise be created with none of
 * them. Only ever handed offices that have no record.
 */
export const createSeatFieldSync =
  (service: OfficeHolderSync) =>
  (officeId: string): Promise<void> =>
    service.syncElectedOffice(officeId, { sendSeatFields: true })

export interface BackfillDeps {
  existingOfficeHolderIds(officeIds: string[]): Promise<Set<string>>
  candidates: CandidateSource
  sync(officeId: string): Promise<void>
}

export interface SyncFailure {
  officeId: string
  error: string
}

export interface BackfillReport {
  requestedIds: string[] | null
  matchedRequestedIds: string[]
  unmatchedRequestedIds: string[]
  candidates: string[]
  alreadyHasRecord: string[]
  missing: string[]
  wouldSkip: { officeId: string; reason: string }[]
  toCreate: string[]
  cappedByLimit: string[]
  attempted: string[]
  unverified: boolean
  created: string[]
  stillMissing: string[]
  skippedBySync: { officeId: string; reason: string }[]
  unexplained: string[]
  failures: SyncFailure[]
}

/**
 * Counts first, then writes, so the dry run prints the population an apply
 * would act on and the write loop is simply not entered.
 *
 * `--limit` orders the offices the sync would create first, so a small first
 * batch is a batch of real creates, and a skip never removes an office from the
 * run: everything missing is still handed to the sync.
 */
export const runBackfill = async (
  deps: BackfillDeps,
  options: BackfillArgs,
): Promise<BackfillReport> => {
  const candidates = await deps.candidates(options.ids)
  const candidateIds = candidates.map(({ id }) => id)
  const existing = await deps.existingOfficeHolderIds(candidateIds)
  const missing = candidates.filter(({ id }) => !existing.has(id))
  const skipReasonOf = new Map(
    missing.flatMap((office) => {
      const reason = syncSkipReason(office)
      return reason ? [[office.id, reason] as const] : []
    }),
  )
  const ordered = [
    ...missing.filter(({ id }) => !skipReasonOf.has(id)),
    ...missing.filter(({ id }) => skipReasonOf.has(id)),
  ].map(({ id }) => id)
  const toCreate =
    options.limit === null ? ordered : ordered.slice(0, options.limit)

  const requested = options.ids
  const matchedRequestedIds = requested
    ? requested.filter((id) => candidateIds.includes(id))
    : []

  const report: BackfillReport = {
    requestedIds: requested,
    matchedRequestedIds,
    unmatchedRequestedIds: requested
      ? requested.filter((id) => !matchedRequestedIds.includes(id))
      : [],
    candidates: candidateIds,
    alreadyHasRecord: candidateIds.filter((id) => existing.has(id)),
    missing: missing.map(({ id }) => id),
    wouldSkip: [...skipReasonOf].map(([officeId, reason]) => ({
      officeId,
      reason,
    })),
    toCreate,
    cappedByLimit: ordered.slice(toCreate.length),
    attempted: [],
    unverified: false,
    created: [],
    stillMissing: [],
    skippedBySync: [],
    unexplained: [],
    failures: [],
  }
  if (!options.apply || toCreate.length === 0) return report

  const failures: SyncFailure[] = []
  await pMap(
    toCreate,
    async (officeId) => {
      try {
        await deps.sync(officeId)
      } catch (error) {
        failures.push({
          officeId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    },
    { concurrency: CONCURRENCY },
  )

  // syncElectedOffice never throws, so a write that did not land is only
  // visible by reading the attempted ids back. A read that fails here must not
  // cost the report: the writes are already committed, so the run says it could
  // not verify rather than throwing away what it knows about them.
  let created: Set<string> | null = null
  try {
    created = await deps.existingOfficeHolderIds(toCreate)
  } catch (error) {
    failures.push({
      officeId: '(verify read)',
      error: error instanceof Error ? error.message : String(error),
    })
  }
  const stillMissing = created ? toCreate.filter((id) => !created.has(id)) : []
  return {
    ...report,
    attempted: toCreate,
    unverified: created === null,
    created: created ? toCreate.filter((id) => created.has(id)) : [],
    stillMissing,
    skippedBySync: stillMissing.flatMap((id) => {
      const reason = skipReasonOf.get(id)
      return reason ? [{ officeId: id, reason }] : []
    }),
    unexplained: stillMissing.filter((id) => !skipReasonOf.has(id)),
    failures,
  }
}

// ── Output ──────────────────────────────────────────────────────────────────

const out = (line = ''): void => {
  process.stdout.write(`${line}\n`)
}

const formatReasons = (offices: { reason: string }[]): string => {
  if (offices.length === 0) return ''
  const byReason = new Map<string, number>()
  for (const { reason } of offices) {
    byReason.set(reason, (byReason.get(reason) ?? 0) + 1)
  }
  return ` (${[...byReason]
    .map(([reason, count]) => `${reason} ${count}`)
    .join(', ')})`
}

export const formatReport = (
  report: BackfillReport,
  apply: boolean,
): string[] => {
  const lines = [
    '',
    '══════════════════════════════════════════════',
    `  HubSpot Office Holder backfill — ${
      apply ? 'APPLY' : 'DRY RUN (nothing written)'
    }`,
    '══════════════════════════════════════════════',
  ]

  if (report.requestedIds) {
    lines.push(
      `  --ids named ${report.requestedIds.length}, ` +
        `${report.matchedRequestedIds.length} are elected offices with a user`,
    )
    if (report.unmatchedRequestedIds.length > 0) {
      lines.push(
        `  --ids that matched nothing: ` +
          report.unmatchedRequestedIds.join(', '),
      )
    }
  }
  lines.push(`  candidates: ${report.candidates.length}`)
  lines.push(
    `  already has an Office Holder (skipped, never written): ` +
      `${report.alreadyHasRecord.length}`,
  )
  lines.push(`  no Office Holder: ${report.missing.length}`)
  lines.push(
    `    of those, the sync's own rules will skip ${report.wouldSkip.length}` +
      formatReasons(report.wouldSkip),
  )

  if (apply) {
    lines.push(`  attempted: ${report.attempted.length}`)
    lines.push(
      report.unverified
        ? '  created: unknown, the read back failed (see the ids below)'
        : `  created: ${report.created.length}`,
    )
    if (report.unverified) {
      lines.push(
        '  The writes above may all have landed. Re-run without --apply ' +
          'once HubSpot answers again: it reads first and creates only what ' +
          'is still missing, so it is the safe way to find out.',
      )
    }
    if (report.skippedBySync.length > 0) {
      lines.push(
        `  still missing, skipped by the sync's own rules ` +
          `(${report.skippedBySync.length})` +
          formatReasons(report.skippedBySync) +
          ':',
      )
      for (const { officeId } of report.skippedBySync) {
        lines.push(`    ${officeId}`)
      }
    }
    if (report.unexplained.length > 0) {
      lines.push(
        `  still missing with no rule to explain it ` +
          `(${report.unexplained.length}):`,
      )
      for (const id of report.unexplained) lines.push(`    ${id}`)
      lines.push(
        '    The sync never throws: it logs a failed upsert, so the reason ' +
          'for each of these is in the log lines above.',
      )
    }
    if (report.failures.length > 0) {
      lines.push(`  threw (${report.failures.length}):`)
      for (const { officeId, error } of report.failures) {
        lines.push(`    ${officeId}: ${error}`)
      }
    }
    if (report.cappedByLimit.length > 0) {
      lines.push(
        `  left for a later run by --limit: ${report.cappedByLimit.length}`,
      )
    }
  } else {
    lines.push(`  would create: ${report.toCreate.length}`)
    for (const id of report.toCreate.slice(0, PREVIEW_IDS)) {
      lines.push(`    ${id}`)
    }
    if (report.toCreate.length > PREVIEW_IDS) {
      lines.push(`    ... and ${report.toCreate.length - PREVIEW_IDS} more`)
    }
    if (report.cappedByLimit.length > 0) {
      lines.push(
        `  beyond --limit: ${report.cappedByLimit.length} (a run without ` +
          '--limit would create them too)',
      )
    }
    lines.push('', 'Nothing was written. Re-run with --apply to create them.')
  }

  return lines
}

// AppModule is deliberately not used: it registers every scheduled job and the
// SQS consumer. Only what the sync reaches is imported, and the HubSpot client
// is provided directly rather than through CrmModule, whose controller pulls a
// graph this script has no use for.
@Module({
  imports: [loggerModule, PrismaModule, ElectionsModule],
  providers: [HubspotService, CrmOfficeHolderService, OrganizationsService],
})
class OfficeHolderBackfillModule {}

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2))
  const config = requireOfficeHolderSyncConfig()
  // Set before Nest boots: PrismaService reads it when it constructs.
  process.env.DATABASE_URL = resolveDatabaseUrl()
  out(
    `Office Holder object ${config.objectTypeId}, sync enabled. ` +
      `${args.apply ? 'APPLY' : 'DRY RUN'}.`,
  )

  const app = await NestFactory.createApplicationContext(
    OfficeHolderBackfillModule,
    { logger: ['error', 'warn'] },
  )

  try {
    const report = await runBackfill(
      {
        existingOfficeHolderIds: (ids) =>
          findExistingOfficeHolderIds(
            createHubspotBatchReader(app.get(HubspotService)),
            config.objectTypeId,
            ids,
          ),
        candidates: createCandidateSource(app.get(PrismaService)),
        sync: createSeatFieldSync(app.get(CrmOfficeHolderService)),
      },
      args,
    )

    for (const line of formatReport(report, args.apply)) out(line)
    if (
      report.failures.length > 0 ||
      report.unexplained.length > 0 ||
      report.unverified
    ) {
      process.exitCode = 1
    }
  } finally {
    await app.close()
  }
}

// Only when invoked directly: under vitest this file is imported for its
// exports and must not boot a Nest app or reach for credentials.
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      `backfill-office-holders failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    process.exit(1)
  })
}
