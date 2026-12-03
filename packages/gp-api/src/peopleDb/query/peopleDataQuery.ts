import { isRecord } from '@/llm/tools/util/isRecord.util'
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
  peopleTable,
} from '../databricks/databricksVoterSql.util'

export const PEOPLE_DATA_RELATION = 'people_data'
const MAX_ROWS = 500
const MAX_SQL_LENGTH = 10_000
const MAX_COLUMNS = 30
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

export type PeopleDataScope = {
  mode: 'win' | 'serve'
  base: 'voters' | 'constituents'
  state: string
  districtType: string
  districtName: string
  overlay?: { organizationSlug: string; districtId: string }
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
  const parts = [
    `SELECT ${projection.join(', ')}`,
    `FROM (SELECT ${columns.map(quote).join(', ')} FROM ` +
      `${serverPeopleRelation(scope, bind)} AS scoped_people` +
      ` WHERE ${scopedWhere}) AS ${PEOPLE_DATA_RELATION}`,
  ]
  if (stmt.where != null) parts.push(`WHERE ${predicate(stmt.where)}`)
  if (group.length) parts.push(`GROUP BY ${group.map(quote).join(', ')}`)
  if (order.length) parts.push(`ORDER BY ${order.join(', ')}`)
  parts.push(`LIMIT ${bind(limit + 1, 'INT')}`)
  return { sql: parts.join(' '), params, limit, columns: [...output.values()] }
}

type ReadArgs = {
  client: Pick<PeopleDbxStatementClient, 'query'>
  scope: PeopleDataScope
  signal?: AbortSignal
}

export const peopleDataCallerSignal = (
  signal?: AbortSignal,
  requestSignal?: AbortSignal,
): AbortSignal | undefined =>
  signal && requestSignal
    ? AbortSignal.any([signal, requestSignal])
    : (signal ?? requestSignal)

export const PEOPLE_DATA_UNAVAILABLE = {
  ok: false,
  reason: 'people_data_unavailable',
} as const
const UNAVAILABLE = PEOPLE_DATA_UNAVAILABLE
const REJECTED = { ok: false, reason: 'unsupported_select' } as const

export const readUploadedContactCounts = async ({
  client,
  scope,
  signal,
}: ReadArgs) => {
  const caller = peopleDataCallerSignal(signal, requestAbortSignal.getStore())
  caller?.throwIfAborted()
  if (
    !validPeopleDataScope(scope) ||
    scope.mode !== 'serve' ||
    !scope.overlay
  ) {
    return UNAVAILABLE
  }
  const { bind, params } = createBag()
  try {
    const sql =
      'SELECT COUNT_IF(`OnUploadedList`),' +
      " COUNT_IF(`OnUploadedList` AND trim(`Email`) <> '')" +
      ` FROM ${serverPeopleRelation(scope, bind, true)} AS scoped_people` +
      ` WHERE ${quote('State')} = ${bind(scope.state)}` +
      ` AND ${quote(scope.districtType)} = ${bind(scope.districtName)}`
    const { rows } = await client.query(
      { sql, params },
      {
        signal,
        rowLimit: 1,
        agentRead: true,
      },
    )
    caller?.throwIfAborted()
    const [uploaded, email] = rows[0] ?? []
    const uploadedContacts = Number(uploaded)
    const withEmail = Number(email)
    return rows.length === 1 &&
      uploaded != null &&
      email != null &&
      Number.isSafeInteger(uploadedContacts) &&
      Number.isSafeInteger(withEmail) &&
      withEmail >= 0 &&
      uploadedContacts >= withEmail
      ? { ok: true as const, uploadedContacts, withEmail }
      : UNAVAILABLE
  } catch {
    caller?.throwIfAborted()
    return UNAVAILABLE
  }
}

export const queryPeopleData = async ({
  client,
  scope,
  signal,
  sql,
}: ReadArgs & { sql: string }) => {
  const caller = peopleDataCallerSignal(signal, requestAbortSignal.getStore())
  caller?.throwIfAborted()
  try {
    const statement = buildPeopleDataStatement(sql, scope)
    const { columns, rows } = await client.query(statement, {
      signal,
      rowLimit: statement.limit + 1,
      agentRead: true,
    })
    caller?.throwIfAborted()
    if (
      columns.length !== statement.columns.length ||
      columns.some(
        (name, i) => name.toLowerCase() !== statement.columns[i]?.toLowerCase(),
      ) ||
      rows.some((row) => row.length !== columns.length)
    )
      return UNAVAILABLE
    return {
      ok: true as const,
      columns: statement.columns,
      rows: rows.slice(0, statement.limit),
      truncated: rows.length > statement.limit,
    }
  } catch (error) {
    caller?.throwIfAborted()
    return error instanceof RejectedPeopleQuery ? REJECTED : UNAVAILABLE
  }
}

export const describePeopleData = async ({
  client,
  scope,
  signal,
}: ReadArgs) => {
  const caller = peopleDataCallerSignal(signal, requestAbortSignal.getStore())
  caller?.throwIfAborted()
  if (!validPeopleDataScope(scope)) return UNAVAILABLE
  const allowed = columnsFor(scope)
  const { bind, params } = createBag()
  const table = peopleTable(scope).split('.').at(-1)
  if (!table) return UNAVAILABLE
  const sql =
    'SELECT COLUMN_NAME, FULL_DATA_TYPE, COMMENT' +
    ` FROM ${PEOPLE_DBX_CATALOG}.information_schema.columns` +
    ` WHERE TABLE_SCHEMA = ${bind(PEOPLE_DBX_SCHEMA)}` +
    ` AND TABLE_NAME = ${bind(table)}` +
    ` AND lower(COLUMN_NAME) IN (${allowed.map((c) => bind(c.toLowerCase())).join(', ')})`
  try {
    const { rows } = await client.query(
      { sql, params },
      {
        signal,
        rowLimit: allowed.length,
        agentRead: true,
      },
    )
    caller?.throwIfAborted()
    const metadata = new Map(
      rows.map(([name, type, description]) => [
        name?.toLowerCase(),
        { type, description },
      ]),
    )
    const columns = allowed.map((name) => ({
      name,
      ...metadata.get(name.toLowerCase()),
    }))
    if (columns.some(({ type }) => !type)) return UNAVAILABLE
    return { relation: PEOPLE_DATA_RELATION, columns }
  } catch {
    caller?.throwIfAborted()
    return UNAVAILABLE
  }
}
