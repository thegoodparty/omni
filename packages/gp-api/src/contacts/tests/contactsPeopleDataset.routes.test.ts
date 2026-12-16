import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { FeaturesService } from '@/features/services/features.service'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { ElectionDistrictService } from '@/peopleDb/services/electionDistrict.service'
import { SERVE_CONSUMER_DATA_FLAG } from '@/peopleDb/services/peopleDataset.service'
import { SERVE_IMPORT_CONTACTS_FLAG } from '@goodparty_org/contracts'

const service = useTestService()

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const VOTERS_TABLE = 'goodparty_data_catalog.mart_gp_api.gp_api_voters'
const CONSTITUENTS_TABLE =
  'goodparty_data_catalog.mart_gp_api.gp_api_constituents'

// One matched upload row, so the org has someone the overlay view returns:
// the join is skipped for an org that has imported nobody.
const seedImportedContact = async (slug: string) => {
  const upload = await service.prisma.contactUpload.create({
    data: {
      organizationSlug: slug,
      name: 'Newsletter',
      fileName: 'people.csv',
      fileKey: `${slug}/people.csv`,
      firstNameColumn: 'First',
      lastNameColumn: 'Last',
      consentAffirmedAt: new Date(),
    },
  })
  await service.prisma.contactUploadMatch.create({
    data: {
      uploadId: upload.id,
      organizationSlug: slug,
      rowIndex: 0,
      outcome: 'matched',
      personId: randomUUID(),
    },
  })
}

// A resident of the office, matched to a civics person: what makes the
// resident layer reachable at all. Their seat is a CivicPanelMembership on the
// office's managed panel, never an OrganizationMembership.
const seedResident = async (slug: string) => {
  const panel = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'test-v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  const user = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `resident-${randomUUID()}@example.com`,
      residentPersonId: randomUUID(),
      residentProfile: {
        create: {
          addressLine1: '9 Resident Rd',
          city: 'Lansing',
          state: 'MI',
          zip: '48933',
        },
      },
    },
  })
  await service.prisma.civicPanelMembership.create({
    data: {
      civicPanelId: panel.id,
      userId: user.id,
      consentVersion: 'test-v1',
      consentAcceptedAt: new Date(),
    },
  })
}

// Which people table a count reads, asserted on the SQL that reaches the
// warehouse rather than on a spy further up: the table is chosen once per
// request from the org and threaded down, and the statement is the only place
// a wrong choice would be visible.
describe('POST /v1/contacts/count — people table', () => {
  const createWinProOrg = async (overrideDistrictId: string = randomUUID()) => {
    const slug = `campaign-dataset-${randomUUID()}`
    await service.prisma.organization.create({
      data: {
        slug,
        ownerId: service.user.id,
        overrideDistrictId,
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `${slug}-campaign`,
        organizationSlug: slug,
        isPro: true,
      },
    })
    return slug
  }

  const createServeOrg = async (overrideDistrictId: string = randomUUID()) => {
    const slug = `eo-dataset-${randomUUID()}`
    await service.prisma.organization.create({
      data: {
        slug,
        ownerId: service.user.id,
        overrideDistrictId,
      },
    })
    return slug
  }

  const countSqlFor = async (
    slug: string,
    flagOn: boolean,
    importContacts = false,
  ) => {
    const isFeatureEnabled = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockImplementation(async ({ feature }) =>
        feature === SERVE_CONSUMER_DATA_FLAG
          ? flagOn
          : feature === SERVE_IMPORT_CONTACTS_FLAG && importContacts,
      )
    vi.spyOn(
      service.app.get(ElectionDistrictService),
      'findDistrictById',
    ).mockImplementation(async (id: string) => ({
      id,
      type: 'City',
      name: 'Lansing',
      state: 'MI',
    }))
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockImplementation(async ({ sql }) =>
        sql.includes('AS voter_count')
          ? { columns: ['voter_count'], rows: [['7']] }
          : { columns: [], rows: [] },
      )

    const response = await service.client.post(
      '/v1/contacts/count',
      {},
      { headers: { [ORG_SLUG_HEADER]: slug } },
    )

    expect(response.status).toBe(201)
    expect(response.data.count).toBe(7)
    return {
      sql: query.mock.calls.map(([statement]) => statement.sql),
      isFeatureEnabled,
    }
  }

  it('reads gp_api_voters for a Win org even with the flag on', async () => {
    const slug = await createWinProOrg()

    const { sql, isFeatureEnabled } = await countSqlFor(slug, true)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(`FROM ${VOTERS_TABLE} v`)
      expect(statement).not.toContain(CONSTITUENTS_TABLE)
    }
    // Win never consults the flag at all.
    expect(isFeatureEnabled).not.toHaveBeenCalledWith(
      expect.objectContaining({ feature: SERVE_CONSUMER_DATA_FLAG }),
    )
  })

  it('reads gp_api_constituents for a Serve org with the flag on', async () => {
    const slug = await createServeOrg()

    const { sql, isFeatureEnabled } = await countSqlFor(slug, true)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(`FROM ${CONSTITUENTS_TABLE} v`)
    }
    expect(isFeatureEnabled).toHaveBeenCalledWith({
      user: service.user.id,
      feature: SERVE_CONSUMER_DATA_FLAG,
    })
  })

  it('reads gp_api_voters for a Serve org with the flag off', async () => {
    const slug = await createServeOrg()

    const { sql } = await countSqlFor(slug, false)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(`FROM ${VOTERS_TABLE} v`)
      expect(statement).not.toContain(CONSTITUENTS_TABLE)
    }
  })

  it('joins a Win org imported contacts over gp_api_voters when serve-import-contacts is on', async () => {
    const slug = await createWinProOrg()
    await seedImportedContact(slug)

    const { sql } = await countSqlFor(slug, true, true)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(
        `FROM (SELECT * FROM ${VOTERS_TABLE}` +
          " WHERE `State` = 'MI' AND `City` = 'Lansing') b FULL OUTER JOIN",
      )
      expect(statement).toContain(
        ` AND matches.organization_slug = '${slug}'` +
          ` AND uploads.organization_slug = '${slug}'`,
      )
      expect(statement).not.toContain('contact_overlay')
      expect(statement).not.toContain('AND NOT is_new')
      expect(statement).not.toContain(CONSTITUENTS_TABLE)
    }
  })

  it('joins the org imported contacts when serve-import-contacts is on', async () => {
    const districtId = randomUUID()
    const slug = await createServeOrg(districtId)
    await seedImportedContact(slug)

    const { sql } = await countSqlFor(slug, true, true)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(
        `FROM (SELECT * FROM ${CONSTITUENTS_TABLE}` +
          " WHERE `State` = 'MI' AND `City` = 'Lansing') b FULL OUTER JOIN",
      )
      expect(statement).toContain(
        ` AND matches.organization_slug = '${slug}'` +
          ` AND uploads.organization_slug = '${slug}'`,
      )
      expect(statement).not.toContain('contact_overlay')
      expect(statement).not.toContain('AND NOT is_new')
    }
  })

  // The overlay is a federated read the warehouse never caches, so an org
  // that has imported nobody reads the plain, cacheable table.
  it('reads the plain table when serve-import-contacts is on but the org has imported nobody', async () => {
    const slug = await createServeOrg()

    const { sql } = await countSqlFor(slug, true, true)

    expect(sql.length).toBeGreaterThan(0)
    for (const statement of sql) {
      expect(statement).toContain(`FROM ${CONSTITUENTS_TABLE} v`)
      expect(statement).not.toContain('FULL OUTER JOIN')
      expect(statement).not.toContain('contact_overlay')
    }
  })

  // The import overlay and the resident layer share one join but not one flag,
  // so controlling them by a single "overlay" bit is how an office gets data
  // it may not read. An office with residents, uploads on file, and
  // serve-import-contacts OFF must join for its residents alone.
  describe('the resident layer, with serve-import-contacts off', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('joins its residents without reaching an upload or an imported person', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
      const slug = await createServeOrg()
      await seedResident(slug)
      // Uploads exist for this org -- the import overlay would find them if
      // the join were opened unconditionally.
      await seedImportedContact(slug)

      const { sql } = await countSqlFor(slug, true, false)

      expect(sql.length).toBeGreaterThan(0)
      for (const statement of sql) {
        // The join happens...
        expect(statement).toContain('FULL OUTER JOIN')
        // ...and reaches only the residents: the panel carries the office,
        // and no upload table is even referenced.
        expect(statement).toContain(` AND p.organization_slug = '${slug}'`)
        expect(statement).toContain(
          'INNER JOIN gp_api_dev_catalog.public.user u',
        )
        expect(statement).not.toContain('contact_upload_match')
        expect(statement).not.toContain('contact_upload uploads')
        // No upload column can win, and no row can read as imported.
        expect(statement).not.toContain('upload_cell_phone')
        expect(statement).not.toContain('upload_address_line')
        expect(statement).not.toContain('upload_email')
        expect(statement).toContain('o.`resident_email` AS `Email`')
        expect(statement).not.toContain("THEN 'imported'")
      }
    })

    it('reads the plain table when the office has no residents', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
      const slug = await createServeOrg()

      const { sql } = await countSqlFor(slug, true, false)

      expect(sql.length).toBeGreaterThan(0)
      for (const statement of sql) {
        expect(statement).toContain(`FROM ${CONSTITUENTS_TABLE} v`)
        expect(statement).not.toContain('FULL OUTER JOIN')
      }
    })

    it('reads the plain table while the switch is off', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'false')
      const slug = await createServeOrg()
      await seedResident(slug)

      const { sql } = await countSqlFor(slug, true, false)

      expect(sql.length).toBeGreaterThan(0)
      for (const statement of sql) {
        expect(statement).toContain(`FROM ${CONSTITUENTS_TABLE} v`)
        expect(statement).not.toContain('FULL OUTER JOIN')
        expect(statement).not.toContain('contact_source')
      }
    })

    it('still reaches uploads when both are on', async () => {
      vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
      const slug = await createServeOrg()
      await seedResident(slug)
      await seedImportedContact(slug)

      const { sql } = await countSqlFor(slug, true, true)

      expect(sql.length).toBeGreaterThan(0)
      for (const statement of sql) {
        expect(statement).toContain('FULL OUTER JOIN')
        expect(statement).toContain('o.`upload_cell_phone`')
        expect(statement).toContain('o.`resident_email`')
        expect(statement).toContain("THEN 'imported'")
        expect(statement).toContain(
          'INNER JOIN gp_api_dev_catalog.public.user u',
        )
        expect(statement).not.toContain('contact_overlay')
      }
    })
  })
})
