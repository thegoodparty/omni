import { describe, expect, it } from 'vitest'
import {
  findProblems,
  parseDroppedColumns,
  parseSchemaColumns,
} from './check-drop-column-same-change'

const baseSchemaWithPassword = [
  'enum Role {',
  '  CANDIDATE',
  '  ADMIN',
  '}',
  '',
  'model User {',
  '  id                    Int      @id @default(autoincrement())',
  '  password              String?',
  '  passwordResetToken    String?  @map("password_reset_token")',
  '  hasPassword           Boolean  @default(false) @map("has_password")',
  '  campaigns             Campaign[]',
  '  role                  Role     @default(CANDIDATE)',
  '',
  '  @@map("user")',
  '}',
].join('\n')

const baseSchemaWithoutPassword = [
  'model User {',
  '  id                    Int      @id @default(autoincrement())',
  '  campaigns             Campaign[]',
  '',
  '  @@map("user")',
  '}',
].join('\n')

const dropMigration = [
  '-- #4604 removed the last reader and writer of these three columns.',
  'ALTER TABLE "user"',
  '  DROP COLUMN "password",',
  '  DROP COLUMN "password_reset_token",',
  '  DROP COLUMN "has_password";',
  '',
  'REVOKE SELECT ON TABLE public."user" FROM databricks_federation;',
  'GRANT SELECT ON TABLE public."user" TO databricks_federation;',
].join('\n')

describe('parseDroppedColumns', () => {
  it('reads every DROP COLUMN from a multi-action ALTER TABLE', () => {
    expect(parseDroppedColumns(dropMigration)).toEqual([
      { table: 'user', column: 'password' },
      { table: 'user', column: 'password_reset_token' },
      { table: 'user', column: 'has_password' },
    ])
  })

  it('reads schema-qualified, IF EXISTS and CASCADE forms, folding unquoted names', () => {
    const sql = [
      'ALTER TABLE public."user" DROP COLUMN IF EXISTS "legacy_id" CASCADE;',
      'alter table campaigns drop column old_slug;',
    ].join('\n')

    expect(parseDroppedColumns(sql)).toEqual([
      { table: 'user', column: 'legacy_id' },
      { table: 'campaigns', column: 'old_slug' },
    ])
  })

  it('ignores comments and non-column DROP actions', () => {
    const sql = [
      '-- ALTER TABLE "user" DROP COLUMN "password";',
      '/* ALTER TABLE "user" DROP COLUMN "has_password"; */',
      'ALTER TABLE "user"',
      '  DROP CONSTRAINT "user_email_key",',
      '  DROP DEFAULT,',
      '  ALTER COLUMN "name" DROP NOT NULL;',
    ].join('\n')

    expect(parseDroppedColumns(sql)).toEqual([])
  })
})

describe('parseSchemaColumns', () => {
  it('maps model fields to their table and column names, skipping relations', () => {
    const columns = parseSchemaColumns(baseSchemaWithPassword)

    expect([...(columns.get('user') ?? [])]).toEqual([
      'id',
      'password',
      'password_reset_token',
      'has_password',
      'role',
    ])
  })

  it('uses the model name as the table when there is no @@map', () => {
    const schema = [
      'model AuditLog {',
      '  id Int @id',
      '  event String @map("event_name")',
      '}',
    ].join('\n')

    expect([...(parseSchemaColumns(schema).get('AuditLog') ?? [])]).toEqual([
      'id',
      'event_name',
    ])
  })
})

describe('findProblems', () => {
  const migration = {
    path: 'packages/gp-api/prisma/schema/migrations/20261216120000_drop_user_password_columns/migration.sql',
    sql: dropMigration,
  }

  it('fails a same-change drop while the base schema still maps the column', () => {
    const problems = findProblems(
      [migration],
      parseSchemaColumns(baseSchemaWithPassword),
    )

    expect(problems).toHaveLength(3)
    expect(problems[0]).toContain('"user"."password"')
    expect(problems[1]).toContain('"user"."password_reset_token"')
    expect(problems[2]).toContain('"user"."has_password"')
    expect(problems[0]).toContain(migration.path)
  })

  it('passes a drop whose base commit already removed the columns', () => {
    expect(
      findProblems([migration], parseSchemaColumns(baseSchemaWithoutPassword)),
    ).toEqual([])
  })

  it('does not catch a two-PR split whose base commit removed the field but prod has not deployed it yet', () => {
    // The release train can still ship both PRs in one run. This check only
    // compares with the base commit, so the drop PR passes here.
    expect(
      findProblems([migration], parseSchemaColumns(baseSchemaWithoutPassword)),
    ).toEqual([])
  })

  it('passes a drop of a column that was never in the base schema', () => {
    const sql = 'ALTER TABLE "user" DROP COLUMN "never_mapped";'

    expect(
      findProblems(
        [{ path: 'migration.sql', sql }],
        parseSchemaColumns(baseSchemaWithPassword),
      ),
    ).toEqual([])
  })
})
