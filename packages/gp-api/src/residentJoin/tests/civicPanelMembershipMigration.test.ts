import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { sync as glob } from 'fast-glob'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPostgresUri, withDatabase } from '@/test-postgres'

// The migration is what moves an existing resident OrganizationMembership row
// onto the office's civic panel. Run the real SQL against rows the test builds,
// rather than restating the join in TS, so a change to one without the other
// fails here.
const DB_NAME = `gp_api_panel_membership_migration_${process.pid}`
const MIGRATION_FILE = `${__dirname}/../../../prisma/schema/migrations/20261216030000_resident_civic_panel_membership/migration.sql`
const MIGRATIONS_BEFORE = `${__dirname}/../../../prisma/schema/migrations`

const migrationFiles = () => glob(`${MIGRATIONS_BEFORE}/*/migration.sql`).sort()

describe('20261216030000 resident civic panel membership', () => {
  let admin: Client
  let client: Client
  let seeded: {
    residentId: number
    managerId: number
    panelId: string
    orgSlug: string
    consentVersion: string
    consentAcceptedAt: Date
    membershipId: number
  }

  beforeAll(async () => {
    const baseUri = await testPostgresUri()
    admin = new Client({ connectionString: baseUri })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${DB_NAME}`)

    client = new Client({ connectionString: withDatabase(baseUri, DB_NAME) })
    await client.connect()

    for (const file of migrationFiles()) {
      if (file.endsWith('_resident_civic_panel_membership/migration.sql'))
        continue
      await client.query(readFileSync(file, 'utf8'))
    }

    const owner = await client.query<{ id: number }>(
      `INSERT INTO "user" ("clerk_id", "email", "updated_at") VALUES ('user_mig_owner', 'mig-owner@example.com', now()) RETURNING "id"`,
    )
    const resident = await client.query<{ id: number }>(
      `INSERT INTO "user" ("clerk_id", "email", "updated_at") VALUES ('user_mig_resident', 'mig-resident@example.com', now()) RETURNING "id"`,
    )
    const manager = await client.query<{ id: number }>(
      `INSERT INTO "user" ("clerk_id", "email", "updated_at") VALUES ('user_mig_manager', 'mig-manager@example.com', now()) RETURNING "id"`,
    )
    const orgSlug = 'eo-migration-panel'
    await client.query(
      `INSERT INTO "organization" ("slug", "owner_id", "custom_position_name", "updated_at") VALUES ($1, $2, 'City Council', now())`,
      [orgSlug, owner.rows[0]!.id],
    )
    const panel = await client.query<{ id: string }>(
      `INSERT INTO "managed_civic_panel"
        ("id", "organization_slug", "invite_message", "consent_version", "approved_at", "goal_members", "updated_at")
       VALUES ('0193f000-0000-7000-8000-000000000001', $1, 'Reply JOIN to hear from me.', 'v1', now(), 100, now())
       RETURNING "id"`,
      [orgSlug],
    )
    const consentAcceptedAt = new Date('2026-12-11T12:00:00.000Z')
    const membership = await client.query<{ id: number }>(
      `INSERT INTO "organization_membership"
        ("organization_slug", "user_id", "role", "consent_version", "consent_accepted_at", "updated_at")
       VALUES ($1, $2, 'resident', 'placeholder-v1', $3, now()) RETURNING "id"`,
      [orgSlug, resident.rows[0]!.id, consentAcceptedAt],
    )
    await client.query(
      `INSERT INTO "organization_membership" ("organization_slug", "user_id", "role", "updated_at")
       VALUES ($1, $2, 'campaignAdmin', now())`,
      [orgSlug, manager.rows[0]!.id],
    )

    seeded = {
      residentId: resident.rows[0]!.id,
      managerId: manager.rows[0]!.id,
      panelId: panel.rows[0]!.id,
      orgSlug,
      consentVersion: 'placeholder-v1',
      consentAcceptedAt,
      membershipId: membership.rows[0]!.id,
    }

    await client.query(readFileSync(MIGRATION_FILE, 'utf8'))
  })

  afterAll(async () => {
    await client?.end()
    await admin?.end()
    const cleanup = new Client({ connectionString: await testPostgresUri() })
    await cleanup.connect()
    await cleanup.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`)
    await cleanup.end()
  })

  it('moves the resident row onto the panel with its consent', async () => {
    const seats = await client.query<{
      civic_panel_id: string
      user_id: number
      consent_version: string | null
      consent_accepted_at: Date | null
    }>(
      `SELECT "civic_panel_id", "user_id", "consent_version", "consent_accepted_at"
       FROM "civic_panel_membership"`,
    )

    expect(seats.rows).toEqual([
      {
        civic_panel_id: seeded.panelId,
        user_id: seeded.residentId,
        consent_version: seeded.consentVersion,
        consent_accepted_at: seeded.consentAcceptedAt,
      },
    ])
  })

  it('removes the resident membership row and keeps the team row', async () => {
    const rows = await client.query<{ user_id: number; role: string }>(
      `SELECT "user_id", "role" FROM "organization_membership" ORDER BY "user_id"`,
    )

    expect(rows.rows).toEqual([
      { user_id: seeded.managerId, role: 'campaignAdmin' },
    ])
  })

  it('drops the role value and the consent columns from organization_membership', async () => {
    const roleValues = await client.query<{ enumlabel: string }>(
      `SELECT e."enumlabel" FROM "pg_enum" e JOIN "pg_type" t ON t."oid" = e."enumtypid"
       WHERE t."typname" = 'OrganizationRole' ORDER BY e."enumsortorder"`,
    )
    expect(roleValues.rows.map((r) => r.enumlabel)).toEqual([
      'owner',
      'campaignAdmin',
      'volunteer',
    ])

    const columns = await client.query<{ column_name: string }>(
      `SELECT "column_name" FROM "information_schema"."columns"
       WHERE "table_name" = 'organization_membership' ORDER BY "column_name"`,
    )
    expect(columns.rows.map((r) => r.column_name)).not.toContain(
      'consent_version',
    )
    expect(columns.rows.map((r) => r.column_name)).not.toContain(
      'consent_accepted_at',
    )
  })
})
