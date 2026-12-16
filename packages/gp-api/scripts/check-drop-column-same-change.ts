/**
 * CI guard: a change cannot drop a column that the Prisma schema at its base
 * commit still maps (ENG-11916).
 *
 * Prisma names every mapped model field in an old task's SELECT/RETURNING,
 * and an old task keeps serving for the drain after a new one boots and runs
 * `prisma migrate deploy`. So a migration added by this change must not drop
 * a column that is still in the Prisma schema at the base commit.
 *
 * This enforces only the same-change ordering. It does not catch a model
 * removal and a drop migration merged as two PRs that reach a coalesced
 * release-train run together: the second PR's base commit already has the
 * field removed. Watch the prod deploy when splitting those PRs.
 *
 * Usage: npx tsx scripts/check-drop-column-same-change.ts [--base <git-ref>]
 */
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const SCHEMAS = [
  {
    migrationsDir: 'packages/gp-api/prisma/schema/migrations',
    schemaDir: 'packages/gp-api/prisma/schema',
  },
  {
    migrationsDir: 'packages/gp-api/prisma-election/schema/migrations',
    schemaDir: 'packages/gp-api/prisma-election/schema',
  },
]
const MIGRATION_FILE = 'migration.sql'

const SCALAR_TYPES = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
  'Unsupported',
])

const IDENTIFIER = '"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$]*'
const IDENTIFIER_GLOBAL = new RegExp(IDENTIFIER, 'g')

// `DROP [ COLUMN ]` with COLUMN omitted; these are keywords, not column names.
const NON_COLUMN_DROPS = new Set([
  'constraint',
  'default',
  'expression',
  'identity',
  'not',
])

export type DroppedColumn = { table: string; column: string }
export type Migration = { path: string; sql: string }
export type SchemaTarget = { migrationsDir: string; schemaDir: string }

export const stripSqlComments = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
    .replace(/--[^\n]*/g, '')

const unquoteIdentifier = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"')
  }
  return trimmed.toLowerCase()
}

const splitActions = (actions: string): string[] => {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  let depth = 0
  for (let i = 0; i < actions.length; i += 1) {
    const char = actions[i]
    if (char === '"') {
      if (inQuotes && actions[i + 1] === '"') {
        current += '""'
        i += 1
        continue
      }
      inQuotes = !inQuotes
      current += char
      continue
    }
    if (!inQuotes) {
      if (char === '(') depth += 1
      if (char === ')') depth = Math.max(0, depth - 1)
      if (char === ',' && depth === 0) {
        parts.push(current)
        current = ''
        continue
      }
    }
    current += char
  }
  parts.push(current)
  return parts
}

export const parseDroppedColumns = (sql: string): DroppedColumn[] => {
  const statements = stripSqlComments(sql)
  const dropped: DroppedColumn[] = []
  const alterTable = /\bALTER\s+TABLE\b([\s\S]*?)(?:;|$)/gi
  const header = new RegExp(
    `^\\s*(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?((?:${IDENTIFIER})(?:\\s*\\.\\s*(?:${IDENTIFIER}))*)\\s+([\\s\\S]*)$`,
    'i',
  )
  const action = new RegExp(
    `^\\s*DROP\\s+(?:(COLUMN)\\s+)?(?:IF\\s+EXISTS\\s+)?(${IDENTIFIER})(?:\\s+(?:RESTRICT|CASCADE))?\\s*$`,
    'i',
  )

  for (const match of statements.matchAll(alterTable)) {
    const parsedHeader = header.exec(match[1] ?? '')
    if (!parsedHeader) continue
    const identifierParts = parsedHeader[1]?.match(IDENTIFIER_GLOBAL) ?? []
    const tableRaw = identifierParts[identifierParts.length - 1]
    const actions = parsedHeader[2]
    if (!tableRaw || !actions) continue
    const table = unquoteIdentifier(tableRaw)
    for (const part of splitActions(actions)) {
      const parsedAction = action.exec(part)
      if (!parsedAction) continue
      const columnKeyword = parsedAction[1]
      const columnRaw = parsedAction[2]
      if (!columnRaw) continue
      if (
        !columnKeyword &&
        !columnRaw.startsWith('"') &&
        NON_COLUMN_DROPS.has(columnRaw.toLowerCase())
      ) {
        continue
      }
      dropped.push({ table, column: unquoteIdentifier(columnRaw) })
    }
  }
  return dropped
}

const parseEnumNames = (lines: string[]): Set<string> => {
  const names = new Set<string>()
  let inEnum = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (!inEnum) {
      const match = /^enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(trimmed)
      if (match?.[1]) {
        names.add(match[1])
        inEnum = true
      }
      continue
    }
    if (trimmed === '}') inEnum = false
  }
  return names
}

export const parseSchemaColumns = (
  schema: string,
): Map<string, Set<string>> => {
  const lines = schema
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//')) return ''
      return line.replace(/\s\/\/.*$/, '')
    })
  const enums = parseEnumNames(lines)
  const columns = new Map<string, Set<string>>()
  let modelName: string | null = null
  let tableName: string | null = null
  let modelColumns: Set<string> | null = null

  const finishModel = () => {
    if (modelName && modelColumns) {
      const table = tableName ?? modelName
      const existing = columns.get(table) ?? new Set<string>()
      for (const column of modelColumns) existing.add(column)
      columns.set(table, existing)
    }
    modelName = null
    tableName = null
    modelColumns = null
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!modelName) {
      const match = /^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(trimmed)
      if (match?.[1]) {
        modelName = match[1]
        modelColumns = new Set()
      }
      continue
    }
    if (trimmed === '}') {
      finishModel()
      continue
    }
    const mapModel = /^@@map\(\s*"([^"]*)"\s*\)/.exec(trimmed)
    if (mapModel?.[1]) {
      tableName = mapModel[1]
      continue
    }
    if (trimmed.startsWith('@@')) continue
    const field = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
      trimmed,
    )
    if (!field?.[1] || !field[2] || !modelColumns) continue
    if (/@ignore\b/.test(trimmed)) continue
    const hasMap = /(?:^|\s)@map\(\s*"([^"]*)"\s*\)/.exec(trimmed)
    const isColumn =
      SCALAR_TYPES.has(field[2]) || enums.has(field[2]) || Boolean(hasMap)
    if (!isColumn) continue
    modelColumns.add(hasMap?.[1] ?? field[1])
  }
  if (modelName) finishModel()
  return columns
}

export const findProblems = (
  migrations: Migration[],
  baseSchema: Map<string, Set<string>>,
): string[] =>
  migrations.flatMap(({ path, sql }) =>
    parseDroppedColumns(sql).flatMap(({ table, column }) => {
      if (!baseSchema.get(table)?.has(column)) return []
      return [
        `${path} drops "${table}"."${column}", but the base commit's Prisma ` +
          'schema still maps that column. Remove the field from the Prisma ' +
          'model in a separate change, then ship the drop only after that ' +
          'change is live in prod (packages/gp-api/prisma/AGENTS.md). This check ' +
          'compares the change only with its base commit.',
      ]
    }),
  )

const git = (args: string[], cwd: string): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }).trim()

const refExists = (ref: string, cwd: string): boolean => {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)
    return true
  } catch {
    return false
  }
}

export const resolveBase = (requested: string | null, cwd: string): string => {
  const candidates = [requested, process.env.BASE_REF, 'origin/main', 'main']
  const base = candidates.find((ref) => ref && refExists(ref, cwd))
  if (!base) {
    throw new Error(
      'No base ref to diff against. Pass --base <git-ref> or set BASE_REF.',
    )
  }
  return base
}

const baseArgument = (argv: string[]): string | null => {
  const index = argv.indexOf('--base')
  if (index === -1) return null
  const value = argv[index + 1]
  if (!value) throw new Error('--base needs a git ref')
  return value
}

const checkTarget = (
  target: SchemaTarget,
  base: string,
  root: string,
): { checked: number; problems: string[] } => {
  const migrationPaths = git(
    [
      'diff',
      '--no-renames',
      '--name-only',
      '--diff-filter=A',
      base,
      'HEAD',
      '--',
      target.migrationsDir,
    ],
    root,
  )
    .split('\n')
    .filter((path) => path.endsWith(`/${MIGRATION_FILE}`))
  const migrations = migrationPaths.map((path) => ({
    path,
    sql: readFileSync(join(root, path), 'utf8'),
  }))
  const schemaFiles = git(
    ['ls-tree', '-r', '--name-only', base, '--', target.schemaDir],
    root,
  )
    .split('\n')
    .filter((path) => path.endsWith('.prisma'))
  const baseSchema = parseSchemaColumns(
    schemaFiles
      .map((path) => git(['show', `${base}:${path}`], root))
      .join('\n'),
  )
  return {
    checked: migrations.length,
    problems: findProblems(migrations, baseSchema),
  }
}

const main = () => {
  const root = git(['rev-parse', '--show-toplevel'], __dirname)
  const base = resolveBase(baseArgument(process.argv.slice(2)), root)
  const checks = SCHEMAS.map((target) => checkTarget(target, base, root))
  const problems = checks.flatMap((check) => check.problems)
  if (problems.length === 0) {
    const count = checks.reduce((total, check) => total + check.checked, 0)
    console.log(
      `Drop columns: ${count} added migration(s) checked against ` +
        `${base}, no column still mapped at the base is dropped.`,
    )
    return
  }
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}

if (require.main === module) main()
