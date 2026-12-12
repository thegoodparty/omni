import { isRecord } from '@/llm/tools/util/isRecord.util'
import { metrics } from '@opentelemetry/api'
import type { PinoLogger } from 'nestjs-pino'
import { parseSingleSelect } from '@/llm/tools/util/sqlAst.util'
import {
  PEOPLE_DBX_CATALOG,
  PEOPLE_DBX_SCHEMA,
} from '../databricks/peopleDbx.config'
import {
  type PeopleDbxStatementClient,
  requestAbortSignal,
} from '../databricks/peopleDbxStatement.client'
import {
  type Bag,
  contactOverlayTable,
  createBag,
  type DbxStatement,
  peopleTable,
} from '../databricks/databricksVoterSql.util'
import { projectPeopleColumn } from './fakeIdentities'

export const PEOPLE_DATA_RELATION = 'people_data'
const MAX_ROWS = 500
const MAX_RESULT_BYTES = 8 * 1024
const MAX_SQL_LENGTH = 10_000
const MAX_COLUMNS = 30
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

export type PeopleDataScope = {
  mode: 'win' | 'serve'
  base: 'voters' | 'constituents'
  state: string
  districtType: string
  districtName: string
  // `uploads` and `residents` are separate because the orgs they serve are
  // gated by different flags: an office that only has residents must not read
  // an upload's values through the agent either.
  overlay?: {
    organizationSlug: string
    districtId: string
    uploads?: true
    residents?: true
  }
  fakeIdentities?: true
}

export const serverPeopleRelation = (
  scope: PeopleDataScope,
  bind: Bag['bind'],
  includeUploadMarker?: true,
): string => {
  if (scope.mode !== 'serve' || !scope.overlay) return peopleTable(scope)
  const { organizationSlug, districtId } = scope.overlay
  return contactOverlayTable(
    {
      ...scope,
      districtId,
      dataset: {
        base: scope.base,
        overlayOrgSlug: organizationSlug,
        overlayDistrictId: districtId,
        ...(scope.overlay.uploads === true && { overlayUploads: true }),
        ...(scope.overlay.residents === true && { residentLayer: true }),
      },
      useVoterOnlyPath: scope.districtType === 'State',
    },
    undefined,
    { bind, includeUploadMarker },
  )
}

type Value = NonNullable<ReturnType<typeof parseSingleSelect>>['stmt'][string]

const SHARED_COLUMNS = [
  'FirstName',
  'LastName',
  'Age',
  'Gender',
  'Residence_Addresses_AddressLine',
  'Residence_Addresses_City',
  'Residence_Addresses_State',
  'Residence_Addresses_Zip',
  'VoterTelephones_CellPhoneFormatted',
  'VoterTelephones_LandlineFormatted',
  'Education_Of_Person',
  'Language_Code',
  'Veteran_Status',
] as const

const WIN_COLUMNS = [
  'Parties_Description',
  'EthnicGroups_EthnicGroup1Desc',
  'VotingPerformanceEvenYearGeneral',
  'VotingPerformanceMinorElection',
] as const

const columnsFor = (scope: PeopleDataScope): readonly string[] =>
  scope.mode === 'win' ? [...SHARED_COLUMNS, ...WIN_COLUMNS] : SHARED_COLUMNS

export const validPeopleDataScope = (scope: PeopleDataScope): boolean =>
  ((scope.mode === 'win' && scope.base === 'voters') ||
    (scope.mode === 'serve' &&
      (scope.base === 'voters' || scope.base === 'constituents'))) &&
  /^[A-Z]{2}$/.test(scope.state) &&
  IDENTIFIER.test(scope.districtType) &&
  scope.districtName.trim() !== '' &&
  (scope.districtType.toLowerCase() !== 'state' ||
    (scope.districtType === 'State' && scope.districtName === scope.state))

const quote = (name: string): string => `\`${name}\``

class RejectedPeopleQuery extends Error {}

const reject = (): never => {
  throw new RejectedPeopleQuery()
}

const readColumn = (expr: Value): string | null => {
  if (
    !isRecord(expr) ||
    expr.type !== 'column_ref' ||
    expr.table != null ||
    expr.collate != null ||
    !isRecord(expr.column) ||
    !isRecord(expr.column.expr)
  )
    return null
  const { type, value } = expr.column.expr
  return type === 'default' && typeof value === 'string' ? value : null
}

const COMPARISONS = new Set(['=', '<>', '!=', '<', '>', '<=', '>='])

export const buildPeopleDataStatement = (
  sql: string,
  scope: PeopleDataScope,
) => {
  if (
    !validPeopleDataScope(scope) ||
    sql.length > MAX_SQL_LENGTH ||
    /(?:--|\/\*|\\)/.test(sql)
  )
    return reject()
  const stmt = parseSingleSelect(sql)?.stmt
  const supported = new Set([
    'type',
    'distinct',
    'columns',
    'into',
    'from',
    'where',
    'groupby',
    'orderby',
    'limit',
  ])
  if (
    !stmt ||
    Object.entries(stmt).some(
      ([key, value]) => value != null && !supported.has(key),
    )
  )
    return reject()
  if (
    !isRecord(stmt.distinct) ||
    stmt.distinct.type != null ||
    !isRecord(stmt.into) ||
    Object.values(stmt.into).some((v) => v != null)
  ) {
    return reject()
  }
  const from: Value =
    Array.isArray(stmt.from) && stmt.from.length === 1 ? stmt.from[0] : null
  if (
    !isRecord(from) ||
    typeof from.table !== 'string' ||
    from.table.toLowerCase() !== PEOPLE_DATA_RELATION ||
    Object.entries(from).some(([key, v]) => key !== 'table' && v != null)
  ) {
    return reject()
  }
  const columns = columnsFor(scope)
  const names = new Map(columns.map((c) => [c.toLowerCase(), c]))
  const column = (expr: Value): string =>
    names.get(readColumn(expr)?.toLowerCase() ?? '') ?? reject()
  const output = new Map<string, string>()
  const groupedColumns = new Set<string>()
  let counts = 0
  if (
    !Array.isArray(stmt.columns) ||
    stmt.columns.length === 0 ||
    stmt.columns.length > MAX_COLUMNS
  )
    return reject()
  const projection = stmt.columns.map((item: Value) => {
    if (!isRecord(item) || !isRecord(item.expr)) return reject()
    const { expr } = item
    let field: string
    let expression: string
    if (expr.type === 'aggr_func') {
      if (
        expr.name !== 'COUNT' ||
        expr.over != null ||
        !isRecord(expr.args) ||
        Object.keys(expr.args).some((key) => key !== 'expr') ||
        !isRecord(expr.args.expr) ||
        expr.args.expr.type !== 'star' ||
        item.as != null
      )
        return reject()
      field = 'people_count'
      expression = `COUNT(*) AS ${quote(field)}`
      counts++
    } else {
      if (item.as != null) return reject()
      field = column(expr)
      expression = quote(field)
      groupedColumns.add(field)
    }
    if (output.has(field.toLowerCase())) return reject()
    output.set(field.toLowerCase(), field)
    return expression
  })
  const group =
    stmt.groupby == null
      ? []
      : isRecord(stmt.groupby) &&
          Array.isArray(stmt.groupby.columns) &&
          Object.keys(stmt.groupby).length === 1
        ? stmt.groupby.columns.map(column)
        : reject()
  if (
    counts
      ? group.length !== groupedColumns.size ||
        new Set(group).size !== group.length ||
        group.some((c) => !groupedColumns.has(c))
      : group.length !== 0
  ) {
    return reject()
  }
  const order =
    stmt.orderby == null
      ? []
      : Array.isArray(stmt.orderby)
        ? stmt.orderby.map((item: Value) => {
            if (
              !isRecord(item) ||
              item.nulls != null ||
              (item.type != null && item.type !== 'ASC' && item.type !== 'DESC')
            ) {
              return reject()
            }
            const field = output.get(readColumn(item.expr)?.toLowerCase() ?? '')
            return field
              ? `${quote(field)} ${item.type === 'DESC' ? 'DESC' : 'ASC'}`
              : reject()
          })
        : reject()
  const limits =
    isRecord(stmt.limit) &&
    stmt.limit.seperator === '' &&
    Array.isArray(stmt.limit.value)
      ? stmt.limit.value
      : reject()
  if (limits.length > 1) return reject()
  const requested: Value = limits[0]
  const limit =
    requested === undefined
      ? MAX_ROWS
      : isRecord(requested) &&
          requested.type === 'number' &&
          typeof requested.value === 'number' &&
          Number.isSafeInteger(requested.value) &&
          requested.value > 0
        ? Math.min(requested.value, MAX_ROWS)
        : reject()

  const { bind, params } = createBag()
  const scopedWhere =
    `${quote('State')} = ${bind(scope.state)} AND ` +
    `${quote(scope.districtType)} = ${bind(scope.districtName)}`
  const literal = (expr: Value): string => {
    if (!isRecord(expr)) return reject()
    if (
      expr.type === 'number' &&
      typeof expr.value === 'number' &&
      Number.isInteger(expr.value) &&
      Math.abs(expr.value) <= 2_147_483_647
    ) {
      return bind(expr.value, 'INT')
    }
    return expr.type === 'single_quote_string' && typeof expr.value === 'string'
      ? bind(expr.value.replace(/''/g, "'"))
      : reject()
  }
  const predicate = (expr: Value, depth = 0): string => {
    if (
      !isRecord(expr) ||
      expr.type !== 'binary_expr' ||
      depth > 20 ||
      typeof expr.operator !== 'string'
    )
      return reject()
    const op = expr.operator.toUpperCase()
    if (op === 'AND' || op === 'OR') {
      return (
        `(${predicate(expr.left, depth + 1)} ${op} ` +
        `${predicate(expr.right, depth + 1)})`
      )
    }
    const left = quote(column(expr.left))
    if (
      (op === 'IS' || op === 'IS NOT') &&
      isRecord(expr.right) &&
      expr.right.type === 'null'
    )
      return `${left} ${op} NULL`
    return COMPARISONS.has(op)
      ? `${left} ${op} ${literal(expr.right)}`
      : reject()
  }
  const scopedColumns = columns.map((c) =>
    projectPeopleColumn(c, 'scoped_people', scope.fakeIdentities === true),
  )
  const parts = [
    `SELECT ${projection.join(', ')}`,
    `FROM (SELECT ${scopedColumns.join(', ')} FROM ` +
      `${serverPeopleRelation(scope, bind)} AS scoped_people` +
      ` WHERE ${scopedWhere}) AS ${PEOPLE_DATA_RELATION}`,
  ]
  if (stmt.where != null) parts.push(`WHERE ${predicate(stmt.where)}`)
  if (group.length) parts.push(`GROUP BY ${group.map(quote).join(', ')}`)
  if (order.length) parts.push(`ORDER BY ${order.join(', ')}`)
  parts.push(`LIMIT ${bind(limit + 1, 'INT')}`)
  return { sql: parts.join(' '), params, limit, columns: [...output.values()] }
}

export type PeopleDataReadArgs = {
  client: Pick<PeopleDbxStatementClient, 'query'>
  logger: Pick<PinoLogger, 'error'>
  scope: PeopleDataScope
  signal?: AbortSignal
}

type ReadOperation = 'query' | 'describe' | 'upload_counts' | 'issue_signals'

export const peopleDataCallerSignal = (
  ...signals: (AbortSignal | undefined)[]
): AbortSignal =>
  AbortSignal.any(
    [...signals, requestAbortSignal.getStore()].filter(
      (value) => value !== undefined,
    ),
  )

export const PEOPLE_DATA_UNAVAILABLE = {
  ok: false,
  reason: 'people_data_unavailable',
} as const
const UNAVAILABLE = PEOPLE_DATA_UNAVAILABLE
const REJECTED = { ok: false, reason: 'unsupported_select' } as const

const readFailures = metrics
  .getMeter('gp-api.people-data')
  .createCounter('people_data.agent_read_failure.count')

export const reportPeopleDataReadFailure = (
  logger: PeopleDataReadArgs['logger'],
  operation: ReadOperation,
  category: 'statement_build_failed' | 'invalid_result_shape',
) => {
  const err = Object.assign(new Error('People data read failed'), {
    code: category,
  })
  logger.error({ err, operation, category }, 'people-db agent read failed')
  readFailures.add(1, { operation, category })
  return UNAVAILABLE
}

export const runPeopleDataRead = async <T extends DbxStatement>(
  { client, logger, signal }: PeopleDataReadArgs,
  caller: AbortSignal,
  operation: ReadOperation,
  build: () => T & { rowLimit: number },
) => {
  let statement: T & { rowLimit: number }
  try {
    statement = build()
  } catch (err) {
    caller.throwIfAborted()
    return err instanceof RejectedPeopleQuery
      ? REJECTED
      : reportPeopleDataReadFailure(logger, operation, 'statement_build_failed')
  }
  try {
    const result = await client.query(statement, {
      signal,
      rowLimit: statement.rowLimit,
      agentRead: true,
    })
    return { ok: true as const, statement, ...result }
  } catch {
    // The statement client reports failures; the caller checks its abort.
    return UNAVAILABLE
  }
}

export const readPeopleCount = (value?: string | null): number => {
  const count = value != null && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(count) ? count : NaN
}

export const readUploadedContactCounts = async (args: PeopleDataReadArgs) => {
  const { scope, logger, signal } = args
  const caller = peopleDataCallerSignal(signal)
  caller.throwIfAborted()
  if (!validPeopleDataScope(scope) || scope.mode !== 'serve' || !scope.overlay)
    return UNAVAILABLE
  const result = await runPeopleDataRead(args, caller, 'upload_counts', () => {
    const { bind, params } = createBag()
    const sql =
      'SELECT COUNT_IF(`OnUploadedList`),' +
      " COUNT_IF(`OnUploadedList` AND trim(`Email`) <> '')" +
      ` FROM ${serverPeopleRelation(scope, bind, true)} AS scoped_people` +
      ` WHERE ${quote('State')} = ${bind(scope.state)}` +
      ` AND ${quote(scope.districtType)} = ${bind(scope.districtName)}`
    return { sql, params, rowLimit: 1 }
  })
  caller.throwIfAborted()
  if (!result.ok) return result
  const [row] = result.rows
  const uploadedContacts = readPeopleCount(row?.[0])
  const withEmail = readPeopleCount(row?.[1])
  return result.rows.length === 1 &&
    row?.length === 2 &&
    withEmail >= 0 &&
    uploadedContacts >= withEmail
    ? { ok: true as const, uploadedContacts, withEmail }
    : reportPeopleDataReadFailure(
        logger,
        'upload_counts',
        'invalid_result_shape',
      )
}

export const queryPeopleData = async (
  args: PeopleDataReadArgs & { sql: string },
) => {
  const { scope, logger, signal, sql } = args
  const caller = peopleDataCallerSignal(signal)
  caller.throwIfAborted()
  const read = await runPeopleDataRead(args, caller, 'query', () => {
    const statement = buildPeopleDataStatement(sql, scope)
    return { ...statement, rowLimit: statement.limit + 1 }
  })
  caller.throwIfAborted()
  if (!read.ok) return read
  const { statement, columns, rows } = read
  if (
    columns.length !== statement.columns.length ||
    columns.some(
      (name, i) => name.toLowerCase() !== statement.columns[i]?.toLowerCase(),
    ) ||
    rows.some((row) => row.length !== columns.length)
  ) {
    return reportPeopleDataReadFailure(logger, 'query', 'invalid_result_shape')
  }
  const result = {
    ok: true as const,
    columns: statement.columns,
    rows: [] as typeof rows,
    truncated: false,
  }
  let bytes = Buffer.byteLength(JSON.stringify(result), 'utf8')
  for (const row of rows.slice(0, statement.limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row), 'utf8')
    if (result.rows.length > 0) bytes++
    if (bytes > MAX_RESULT_BYTES) break
    result.rows.push(row)
  }
  result.truncated = result.rows.length < rows.length
  return result
}

export const describePeopleData = async (args: PeopleDataReadArgs) => {
  const { scope, logger, signal } = args
  const caller = peopleDataCallerSignal(signal)
  caller.throwIfAborted()
  if (!validPeopleDataScope(scope)) return UNAVAILABLE
  const allowed = columnsFor(scope)
  const result = await runPeopleDataRead(args, caller, 'describe', () => {
    const { bind, params } = createBag()
    const table = peopleTable(scope).split('.').at(-1)
    if (!table) throw new Error('Missing people mart table')
    const sql =
      'SELECT COLUMN_NAME, FULL_DATA_TYPE, COMMENT' +
      ` FROM ${PEOPLE_DBX_CATALOG}.information_schema.columns` +
      ` WHERE TABLE_SCHEMA = ${bind(PEOPLE_DBX_SCHEMA)}` +
      ` AND TABLE_NAME = ${bind(table)}` +
      ` AND lower(COLUMN_NAME) IN (${allowed.map((c) => bind(c.toLowerCase())).join(', ')})`
    return { sql, params, rowLimit: allowed.length }
  })
  caller.throwIfAborted()
  if (!result.ok) return result
  const metadata = new Map(
    result.rows.map(([name, type, description]) => [
      name?.toLowerCase(),
      { type, description },
    ]),
  )
  const columns = allowed.map((name) => ({
    name,
    ...metadata.get(name.toLowerCase()),
  }))
  if (
    metadata.size !== result.rows.length ||
    result.rows.some((row) => row.length !== 3 || !row[0]) ||
    columns.some(({ type }) => !type?.trim())
  ) {
    return reportPeopleDataReadFailure(
      logger,
      'describe',
      'invalid_result_shape',
    )
  }
  return { relation: PEOPLE_DATA_RELATION, columns }
}
