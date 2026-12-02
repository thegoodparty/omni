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
import type { ElectedOfficeWinSource } from '@/generated/prisma'
import { Prisma } from '@/generated/prisma'
import { loggerModule } from '@/observability/logging/logger-module'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { PrismaModule } from '@/prisma/prisma.module'
import { PrismaService } from '@/prisma/prisma.service'
import { isTestUser } from '@/users/util/users.util'
import {
  COMPANY_OBJECT_TYPE,
  CONTACT_OBJECT_TYPE,
  CrmOfficeHolderService,
  getOfficeHolderConfig,
  OFFICE_HOLDER_ID_PROPERTY,
  type OfficeHolderConfig,
} from './services/crmOfficeHolder.service'
import { isPreparedOffice } from './util/electedOffice.util'

// HubSpot's batch endpoints take 100 inputs.
const BATCH_READ_SIZE = 100
// The v4 associations batch API takes up to 1,000; the full run is about 1,900
// records, so this is read in chunks rather than one call that would 400.
const ASSOCIATION_BATCH_SIZE = 500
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
 * The value `deploy/index.ts` sets `OTEL_SERVICE_ENVIRONMENT` to for the prod
 * stack. Dev and previews write to the same HubSpot portal as prod, so the four
 * sync settings below cannot tell a prod run from a dev one; this marker can,
 * because it is the deploy's own per-environment value.
 */
const PROD_SERVICE_ENVIRONMENT = 'prod'

/**
 * Refuses anything that is not the prod deployment. Checked before the sync
 * config, because a dev task has the prod portal's token: a dev run would
 * satisfy the four settings if they were ever set there and write to prod.
 */
const requireProdEnvironment = (env: NodeJS.ProcessEnv = process.env): void => {
  const environment = env.OTEL_SERVICE_ENVIRONMENT
  if (environment === PROD_SERVICE_ENVIRONMENT) return
  throw new Error(
    'This backfill writes to the HubSpot portal prod uses, so it refuses to ' +
      `run outside the prod deployment. OTEL_SERVICE_ENVIRONMENT is ` +
      `"${environment ?? ''}", and it must be ` +
      `"${PROD_SERVICE_ENVIRONMENT}" (the value deploy/index.ts sets for the ` +
      'prod stack). Nothing was read and nothing was written.',
  )
}

/**
 * The sync skips silently when it is off or unconfigured, so a run in the
 * wrong environment would otherwise report success having created nothing.
 */
const requireOfficeHolderSyncConfig = (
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

interface BackfillArgs {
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
const resolveDatabaseUrl = (env: NodeJS.ProcessEnv = process.env): string => {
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

const parseArgs = (argv: string[]): BackfillArgs => {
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

/**
 * One error out of a batch read. `context` is where HubSpot names the ids the
 * error is about: for an `OBJECT_NOT_FOUND` it is `{ ids: [...] }` listing every
 * id in the batch with no record, which is what makes a partial answer safe to
 * read. Kept whole rather than reduced to `message` for exactly that reason.
 */
type OfficeHolderBatchError = {
  category: string
  message: string
  context?: { ids?: string[] }
}

type OfficeHolderBatchReadResult = {
  results: { id: string; properties: Record<string, string | null> }[]
  errors?: OfficeHolderBatchError[]
}

/** One HubSpot batch read of Office Holder records, by the office id property. */
type OfficeHolderBatchReader = (
  objectTypeId: string,
  body: BatchReadInputSimplePublicObjectId,
) => Promise<OfficeHolderBatchReadResult>

/**
 * HubSpot reports an `idProperty` value with no matching record as this error,
 * which is the expected answer for every office this script exists to create.
 * Everything else in `errors` is a real failure.
 */
const OBJECT_NOT_FOUND = 'OBJECT_NOT_FOUND'

/** The app's own client, through the same shape the service upserts with. */
const createHubspotBatchReader =
  (hubspot: HubspotService): OfficeHolderBatchReader =>
  async (objectTypeId, body) => {
    const response = await hubspot.client.crm.objects.batchApi.read(
      objectTypeId,
      body,
    )
    // A partly rejected batch comes back as a 207 with an `errors` body, which
    // the SDK resolves rather than throws.
    return 'errors' in response && response.errors?.length
      ? { results: response.results, errors: response.errors.map(toBatchError) }
      : { results: response.results }
  }

/**
 * The Contact and Company each record is linked to. v4 associations read in
 * batches per target type, the same API the sync writes them with. A record can
 * legitimately have no link, so a missing entry is not an error here; the caller
 * decides which absences were expected.
 */
const createAssociationReader =
  (hubspot: HubspotService, objectTypeId: string): OfficeHolderLinks =>
  async (records) => {
    const linked = new Map<string, Set<string>>()

    for (const toObjectType of [CONTACT_OBJECT_TYPE, COMPANY_OBJECT_TYPE]) {
      for (const batch of chunk(records, ASSOCIATION_BATCH_SIZE)) {
        const response =
          await hubspot.client.crm.associations.v4.batchApi.getPage(
            objectTypeId,
            toObjectType,
            {
              inputs: batch.map(({ officeHolderId }) => ({
                id: officeHolderId,
              })),
            },
          )
        // A 207 with errors is not "these records have no links": the batch
        // was not answered, so nothing here can be read as an absence.
        if ('errors' in response && response.errors?.length) {
          throw new Error(
            `HubSpot's association read reported ` +
              `${response.errors.length} error(s) for ${toObjectType}: ` +
              `${response.errors.map(({ message }) => message).join('; ')}`,
          )
        }
        for (const result of response.results) {
          // Both ids are typed `string` but the SDK's serializer passes a
          // primitive through unchanged, and HubSpot documents `toObjectId` as
          // a JSON number, so a numeric id would miss a `Set.has('123')` and
          // report every existing link as missing.
          const officeHolderId = String(result._from.id)
          const targets = linked.get(officeHolderId) ?? new Set<string>()
          for (const { toObjectId } of result.to) {
            targets.add(String(toObjectId))
          }
          linked.set(officeHolderId, targets)
        }
      }
    }

    // Keyed by office id, which is what the report talks about.
    const byOfficeId = new Map<string, Set<string>>()
    for (const { officeId, officeHolderId } of records) {
      byOfficeId.set(officeId, linked.get(officeHolderId) ?? new Set())
    }
    return byOfficeId
  }

// The SDK types `context` as `{ [key: string]: string[] }` already, but the
// body of a thrown 404 arrives untyped, so one narrowing serves both.
const toBatchError = (error: unknown): OfficeHolderBatchError => {
  const shaped =
    typeof error === 'object' && error !== null ? error : ({} as object)
  const category =
    'category' in shaped && typeof shaped.category === 'string'
      ? shaped.category
      : ''
  const message =
    'message' in shaped && typeof shaped.message === 'string'
      ? shaped.message
      : ''
  const context = 'context' in shaped ? shaped.context : undefined
  const ids =
    typeof context === 'object' &&
    context !== null &&
    'ids' in context &&
    Array.isArray(context.ids)
      ? context.ids.filter((id): id is string => typeof id === 'string')
      : undefined
  return { category, message, ...(ids ? { context: { ids } } : {}) }
}

/**
 * Which of these offices have an Office Holder record. Fail-closed: an office
 * counts as missing only when HubSpot said so about that specific id.
 *
 * Every requested id must be accounted for, either by appearing in `results` or
 * by being named in an `OBJECT_NOT_FOUND` error's `context.ids`. Anything else
 * (an id HubSpot never mentioned, an error naming no ids, a category that is
 * not a not-found) aborts the run before a single write, because the write that
 * follows sends the seat fields and the data platform owns those.
 *
 * HubSpot also answers a batch whose ids are all missing as a 404 whose body is
 * one `OBJECT_NOT_FOUND` error naming those ids, which the SDK throws; that body
 * goes through the same accounting.
 */
const findExistingOfficeHolders = async (
  read: OfficeHolderBatchReader,
  objectTypeId: string,
  officeIds: string[],
): Promise<Map<string, string>> => {
  const existing = new Map<string, string>()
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
      if (!isNotFound(error)) throw error
      page = { results: [], errors: notFoundErrorsFrom(error) }
    }
    accountForBatch(batch, page, existing)
  }

  return existing
}

/**
 * Folds one batch's answer into `existing`, throwing if any id in the batch is
 * neither found nor reported missing.
 */
const accountForBatch = (
  batch: string[],
  page: OfficeHolderBatchReadResult,
  existing: Map<string, string>,
): void => {
  const requested = new Set(batch)
  const accountedFor = new Set<string>()

  for (const { id, properties } of page.results) {
    const officeId = properties[OFFICE_HOLDER_ID_PROPERTY]
    if (!officeId || !requested.has(officeId)) continue
    existing.set(officeId, id)
    accountedFor.add(officeId)
  }

  const unexpected: OfficeHolderBatchError[] = []
  for (const error of page.errors ?? []) {
    if (error.category !== OBJECT_NOT_FOUND) {
      unexpected.push(error)
      continue
    }
    for (const id of error.context?.ids ?? []) {
      if (requested.has(id)) accountedFor.add(id)
    }
  }
  if (unexpected.length > 0) {
    throw new Error(
      `HubSpot's Office Holder batch read reported ${unexpected.length} ` +
        `error(s) that are not a missing record: ` +
        `${unexpected.map(({ message }) => message).join('; ')}. ` +
        'Nothing was written, because an office this read could not see ' +
        "would be overwritten with the app's seat fields.",
    )
  }

  const unaccounted = batch.filter((id) => !accountedFor.has(id))
  if (unaccounted.length > 0) {
    throw new Error(
      `HubSpot's Office Holder batch read accounted for ` +
        `${batch.length - unaccounted.length} of ${batch.length} ids, and said ` +
        `nothing about the rest: ${unaccounted.join(', ')}. Nothing was ` +
        'written, because an id this read could not classify would be ' +
        "written with the app's seat fields.",
    )
  }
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

/**
 * The errors out of a thrown 404. The SDK hands a 4xx body back as the parsed
 * object, which is the same `StandardError` HubSpot puts in a 207, but it does
 * so through an untyped path, so this reads it as one and falls back to a single
 * context-less error rather than guessing at ids.
 */
const notFoundErrorsFrom = (error: unknown): OfficeHolderBatchError[] => {
  const body =
    typeof error === 'object' && error !== null && 'body' in error
      ? error.body
      : undefined
  const errors =
    typeof body === 'object' && body !== null && 'errors' in body
      ? body.errors
      : undefined
  return Array.isArray(errors) && errors.length > 0
    ? errors.map(toBatchError)
    : [toBatchError(body)]
}

// ── Candidates ──────────────────────────────────────────────────────────────

type CandidateOffice = {
  id: string
  userEmail: string | null
  testModeCreatedAt: Date | null
  winSource: ElectedOfficeWinSource | null
  onboardingCompletedAt: Date | null
  /** The Contact the sync links to, when the user has one stored. */
  contactHubspotId: string | null
  /** The Company of the campaign that won the office, when it has one. */
  companyHubspotId: string | null
}

type CandidateSource = (ids: string[] | null) => Promise<CandidateOffice[]>

const createCandidateSource =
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
        user: { select: { email: true, metaData: true } },
        campaign: { select: { data: true } },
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
      contactHubspotId: hubspotIdOf(office.user?.metaData),
      companyHubspotId: hubspotIdOf(office.campaign?.data),
    }))
  }

/**
 * `metaData.hubspotId` on a user and `data.hubspotId` on a campaign are the same
 * field name in two JSON columns, and both are untyped at this point.
 */
const hubspotIdOf = (json: unknown): string | null => {
  const id =
    typeof json === 'object' && json !== null && 'hubspotId' in json
      ? json.hubspotId
      : undefined
  // A JSON number is what the column can hold, and the sync passes the value
  // straight through to `associate`, so it is a real link target either way.
  if (typeof id === 'number') return Number.isFinite(id) ? String(id) : null
  return typeof id === 'string' && id.length > 0 ? id : null
}

/**
 * The sync's own skips, in the order it applies them, through the predicates it
 * uses. This only labels an office for the report; it never decides whether the
 * office is handed to the sync, so a rule changing there cannot make an office
 * here silently unwritten.
 */
const syncSkipReason = (office: CandidateOffice): string | null => {
  if (office.userEmail === null) return 'no user'
  if (isPreparedOffice(office)) return 'prepared office'
  if (isTestUser({ email: office.userEmail })) return 'test user'
  if (office.testModeCreatedAt) return 'test-mode organization'
  return null
}

// ── The run ────────────────────────────────────────────────────────────────

interface OfficeHolderSync {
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
const createSeatFieldSync =
  (service: OfficeHolderSync) =>
  (officeId: string): Promise<void> =>
    service.syncElectedOffice(officeId, { sendSeatFields: true })

/**
 * The associations on these Office Holder records, keyed by office id. The sync
 * links each record to a Contact and a Company and swallows a failure there
 * (it logs and carries on), so a record can exist with no link and read as
 * created. Returns null for an office whose links could not be read.
 */
type OfficeHolderLinks = (
  records: { officeId: string; officeHolderId: string }[],
) => Promise<Map<string, Set<string>>>

interface BackfillDeps {
  existingOfficeHolders(officeIds: string[]): Promise<Map<string, string>>
  candidates: CandidateSource
  sync(officeId: string): Promise<void>
  links: OfficeHolderLinks
}

interface LinkProblem {
  officeId: string
  missing: string[]
}

interface SyncFailure {
  officeId: string
  error: string
}

interface BackfillReport {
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
  foundOnRecheck: string[]
  notAttempted: string[]
  unverified: boolean
  created: string[]
  stillMissing: string[]
  skippedBySync: { officeId: string; reason: string }[]
  unexplained: string[]
  linksUnreadable: boolean
  linkProblems: LinkProblem[]
  failures: SyncFailure[]
}

/**
 * Counts first, then writes, so the dry run prints the population an apply
 * would act on and the write loop is simply not entered.
 *
 * The counts come from one read over every candidate. The writes then read
 * again, one batch at a time, immediately before writing that batch, because the
 * app's own sync can create a record between the count and the write and the
 * write would overwrite its seat fields. An office the re-read finds is dropped
 * from the write and reported as `foundOnRecheck`.
 *
 * `--limit` orders the offices the sync would create first, so a small first
 * batch is a batch of real creates, and a skip never removes an office from the
 * run: everything missing is still handed to the sync.
 */
const runBackfill = async (
  deps: BackfillDeps,
  options: BackfillArgs,
): Promise<BackfillReport> => {
  const candidates = await deps.candidates(options.ids)
  const candidateIds = candidates.map(({ id }) => id)
  const existing = await deps.existingOfficeHolders(candidateIds)
  const missing = candidates.filter(({ id }) => !existing.get(id))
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
    alreadyHasRecord: candidateIds.filter((id) => existing.get(id)),
    missing: missing.map(({ id }) => id),
    wouldSkip: [...skipReasonOf].map(([officeId, reason]) => ({
      officeId,
      reason,
    })),
    toCreate,
    cappedByLimit: ordered.slice(toCreate.length),
    attempted: [],
    foundOnRecheck: [],
    notAttempted: [],
    unverified: false,
    created: [],
    stillMissing: [],
    skippedBySync: [],
    unexplained: [],
    linksUnreadable: false,
    linkProblems: [],
    failures: [],
  }
  if (!options.apply || toCreate.length === 0) return report

  const officeById = new Map(candidates.map((office) => [office.id, office]))
  const attempted: string[] = []
  const foundOnRecheck: string[] = []
  const notAttempted: string[] = []
  const failures: SyncFailure[] = []

  for (const [batchIndex, batch] of chunk(
    toCreate,
    BATCH_READ_SIZE,
  ).entries()) {
    // Read this batch now, not at count time: an office the app's own sync
    // wrote in between must not have its seat fields overwritten here.
    const present = await deps
      .existingOfficeHolders(batch)
      .catch((error: unknown) => {
        failures.push({
          officeId: '(recheck read)',
          error: error instanceof Error ? error.message : String(error),
        })
        return null
      })
    if (present === null) {
      // Nothing from here on is written: writing without the read that makes
      // the seat fields safe is the one thing this script will not do.
      notAttempted.push(
        ...chunk(toCreate, BATCH_READ_SIZE).slice(batchIndex).flat(),
      )
      break
    }
    foundOnRecheck.push(...batch.filter((id) => present.get(id)))
    const targets = batch.filter((id) => !present.get(id))
    attempted.push(...targets)

    await pMap(
      targets,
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
  }

  if (attempted.length === 0) {
    return { ...report, foundOnRecheck, notAttempted, failures }
  }

  // syncElectedOffice never throws, so a write that did not land is only
  // visible by reading the attempted ids back. A read that fails here must not
  // cost the report: the writes are already committed, so the run says it could
  // not verify rather than throwing away what it knows about them.
  let created: Map<string, string> | null = null
  try {
    created = await deps.existingOfficeHolders(attempted)
  } catch (error) {
    failures.push({
      officeId: '(verify read)',
      error: error instanceof Error ? error.message : String(error),
    })
  }
  if (notAttempted.length > 0) {
    failures.push({
      officeId: '(not attempted)',
      error:
        `${notAttempted.length} office(s) were left unwritten after a ` +
        'failed recheck read',
    })
  }
  const stillMissing = created ? attempted.filter((id) => !created.get(id)) : []
  const { linksUnreadable, linkProblems } = created
    ? await checkLinks(deps, officeById, attempted, created)
    : { linksUnreadable: false, linkProblems: [] }
  return {
    ...report,
    attempted,
    foundOnRecheck,
    notAttempted,
    unverified: created === null,
    linksUnreadable,
    linkProblems,
    created: created ? attempted.filter((id) => created.get(id)) : [],
    stillMissing,
    skippedBySync: stillMissing.flatMap((id) => {
      const reason = skipReasonOf.get(id)
      return reason ? [{ officeId: id, reason }] : []
    }),
    unexplained: stillMissing.filter((id) => !skipReasonOf.has(id)),
    failures,
  }
}

/**
 * Which of the created records are missing a link the sync should have made.
 *
 * The sync links each record to the user's Contact and to the Company of the
 * winning campaign, and catches a failure on either (service, after the upsert).
 * So a record that exists can still be unlinked, and the create count alone
 * would report it as finished. Only a link that had a target to begin with is
 * checked: a user with no stored HubSpot id, or an office with no campaign
 * Company, is expected to be one link short.
 */
const checkLinks = async (
  deps: BackfillDeps,
  officeById: Map<string, CandidateOffice>,
  attempted: string[],
  created: Map<string, string>,
): Promise<{ linksUnreadable: boolean; linkProblems: LinkProblem[] }> => {
  const records = attempted.flatMap((officeId) => {
    const officeHolderId = created.get(officeId)
    return officeHolderId ? [{ officeId, officeHolderId }] : []
  })
  if (records.length === 0) return { linksUnreadable: false, linkProblems: [] }

  const present = await deps.links(records).catch(() => null)
  if (present === null) return { linksUnreadable: true, linkProblems: [] }

  const linkProblems = records.flatMap(({ officeId }) => {
    const office = officeById.get(officeId)
    const linked = present.get(officeId)
    if (!office || !linked) return []
    const missing = [
      ...(office.contactHubspotId && !linked.has(office.contactHubspotId)
        ? ['Contact']
        : []),
      ...(office.companyHubspotId && !linked.has(office.companyHubspotId)
        ? ['Company']
        : []),
    ]
    return missing.length > 0 ? [{ officeId, missing }] : []
  })
  return { linksUnreadable: false, linkProblems }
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

const formatReport = (report: BackfillReport, apply: boolean): string[] => {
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
  // The stop rule compares this line, which counts every office with no
  // record, against the data platform's figure, which was measured the same
  // way: skips included.
  lines.push(`  no Office Holder: ${report.missing.length}`)
  lines.push(
    `    of those, the sync's own rules will skip ${report.wouldSkip.length}` +
      formatReasons(report.wouldSkip),
  )
  lines.push(
    `  would create (sync skips excluded, so this is the real write count): ` +
      `${report.missing.length - report.wouldSkip.length}`,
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
    if (report.foundOnRecheck.length > 0) {
      lines.push(
        `  found on the read before writing, so left alone ` +
          `(${report.foundOnRecheck.length}):`,
      )
      for (const id of report.foundOnRecheck) lines.push(`    ${id}`)
    }
    if (report.notAttempted.length > 0) {
      lines.push(
        `  NOT ATTEMPTED after a failed read (${report.notAttempted.length}):`,
      )
      for (const id of report.notAttempted) lines.push(`    ${id}`)
      lines.push(
        '    Nothing was written for these. Re-run without --apply to see ' +
          'them again, then --apply.',
      )
    }
    if (report.linksUnreadable) {
      lines.push(
        '  links: could not be read, so a created record may be missing its ' +
          'Contact or Company link and still be counted above',
      )
    }
    if (report.linkProblems.length > 0) {
      lines.push(
        `  created but missing a link (${report.linkProblems.length}):`,
      )
      for (const { officeId, missing } of report.linkProblems) {
        lines.push(`    ${officeId}: no ${missing.join(' or ')} link`)
      }
      lines.push(
        '    The sync logs a link failure and carries on, and a re-run of this ' +
          'script does NOT fix it: every office with a record is skipped, so ' +
          'the sync never reaches the link. Post these ids in the thread. The ' +
          'link is repaired by an ordinary app write on that office (it ' +
          're-runs the sync, associations included) or by hand in HubSpot.',
      )
    }
    if (report.cappedByLimit.length > 0) {
      lines.push(
        `  left for a later run by --limit: ${report.cappedByLimit.length}`,
      )
    }
  } else {
    lines.push(
      `  this run would write: ${report.toCreate.length}` +
        (report.cappedByLimit.length > 0 ? ' (capped by --limit)' : ''),
    )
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

/**
 * AppModule is deliberately not used: it registers every scheduled job and the
 * SQS consumer. Only what the sync reaches is imported, and the HubSpot client
 * is provided directly rather than through CrmModule, whose controller pulls a
 * graph this script has no use for.
 *
 * `ElectionsModule` is imported here rather than at the top of the file, and
 * that is deliberate. Its graph throws at import time on a missing vendor key
 * (`MAILGUN_API_KEY` today), and a static import would hand a non-prod run that
 * error instead of the prod-environment refusal this script exists to give it.
 * `OrganizationsService` needs it for the office context read.
 */
const createModule = async () => {
  const { ElectionsModule } = await import('../elections/elections.module.js')
  @Module({
    imports: [loggerModule, PrismaModule, ElectionsModule],
    providers: [HubspotService, CrmOfficeHolderService, OrganizationsService],
  })
  class OfficeHolderBackfillModule {}
  return OfficeHolderBackfillModule
}

const main = async (): Promise<void> => {
  requireProdEnvironment()
  const args = parseArgs(process.argv.slice(2))
  const config = requireOfficeHolderSyncConfig()
  // Set before Nest boots: PrismaService reads it when it constructs.
  process.env.DATABASE_URL = resolveDatabaseUrl()
  out(
    `Office Holder object ${config.objectTypeId}, sync enabled. ` +
      `${args.apply ? 'APPLY' : 'DRY RUN'}.`,
  )

  const app = await NestFactory.createApplicationContext(await createModule(), {
    logger: ['error', 'warn'],
  })

  try {
    const report = await runBackfill(
      {
        existingOfficeHolders: (ids) =>
          findExistingOfficeHolders(
            createHubspotBatchReader(app.get(HubspotService)),
            config.objectTypeId,
            ids,
          ),
        candidates: createCandidateSource(app.get(PrismaService)),
        sync: createSeatFieldSync(app.get(CrmOfficeHolderService)),
        links: createAssociationReader(
          app.get(HubspotService),
          config.objectTypeId,
        ),
      },
      args,
    )

    for (const line of formatReport(report, args.apply)) out(line)
    if (
      report.failures.length > 0 ||
      report.unexplained.length > 0 ||
      report.unverified ||
      report.linksUnreadable ||
      report.linkProblems.length > 0 ||
      report.notAttempted.length > 0
    ) {
      process.exitCode = 1
    }
  } finally {
    await app.close()
  }
}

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
