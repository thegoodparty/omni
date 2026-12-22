import {
  type Bbox,
  decodePrecinctPair,
  DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS,
  DOOR_KNOCKING_UNIT_KEY_COLUMNS,
  HOUSEHOLD_KEY_RESIDENCE_COLUMNS,
  isLegacyDoorKnockingUnitKey,
  type IdOverrides,
  PEOPLE_FILTER_SOURCES,
} from '@goodparty_org/contracts'
import {
  AFFINITY_COLUMNS,
  type AffinityColumn,
  DEFAULT_AFFINITY_COLUMN,
} from '../affinityColumns.const'
import {
  FilterData,
  filtersSchema,
  type FilterOperator,
} from '../schemas/filters.schema'
import { VALUE_MAPPERS } from '../utils/valueMappers.util'
import { earlyVoteStatusToMart } from '../earlyVoteStatus'
import {
  ALL_KNOWN_PARTY_VALUES,
  POLITICAL_PARTY_EXACT_VALUES,
  POLITICAL_PARTY_OTHER,
  RULED_POLITICAL_PARTIES,
  type RuledParty,
} from '../utils/politicalParty.rules'
import {
  CONTACT_OVERLAY_DOWNLOAD_COLUMNS,
  DOWNLOAD_COLUMNS,
  type ExcludableVoterColumn,
} from '../voter.select'
import type { PeopleDataset } from '../services/peopleDataset.service'
import {
  PEOPLE_DBX_CATALOG,
  PEOPLE_DBX_SCHEMA,
  peopleDbxFederationCatalog,
} from './peopleDbx.config'

const TABLE = (name: string): string =>
  `${PEOPLE_DBX_CATALOG}.${PEOPLE_DBX_SCHEMA}.${name}`

// A gp-api Postgres table read live through Lakehouse Federation, for the
// contact overlay join.
const federatedTable = (name: string): string =>
  `${peopleDbxFederationCatalog()}.public.${name}`

const PEOPLE_TABLE_NAMES: Record<PeopleDataset['base'], string> = {
  voters: 'gp_api_voters',
  constituents: 'gp_api_constituents',
}

export const peopleTable = (dataset: PeopleDataset): string =>
  TABLE(PEOPLE_TABLE_NAMES[dataset.base])

const MIN_SUBSTRING_TOKEN_LENGTH = 3

// Everything a caller supplies is a BOUND parameter, never spliced into the
// statement. Two things cannot be bound and are handled below instead: the L2
// district column, which is an identifier rather than a value, and uuid id
// sets, which can exceed the API's 10,000-parameter ceiling.
export type DbxParamType = 'STRING' | 'INT'

export type DbxParam = {
  name: string
  value: string | null
  type: DbxParamType
}

export type DbxStatement = { sql: string; params: DbxParam[] }

export type Bag = {
  params: DbxParam[]
  bind: (value: string | number | null, type?: DbxParamType) => string
}

export const createBag = (): Bag => {
  const params: DbxParam[] = []
  return {
    params,
    bind: (value, type = 'STRING') => {
      const name = `p${params.length}`
      params.push({
        name,
        value: value === null ? null : String(value),
        type,
      })
      return `:${name}`
    },
  }
}

const ident = (name: string): string => `\`${name.replace(/`/g, '``')}\``

export const col = (name: string): string => `v.${ident(name)}`

// A person's census tract: the first 11 digits of their block group GEOID.
export const tractSql = (): string =>
  `substr(${col('Census_Block_Group_Geoid')}, 1, 11)`

// Each component COALESCE'd so a NULL doesn't void the key, TRIM'd and UPPER'd
// so formatting differences group together, joined on a delimiter that cannot
// occur inside a component. Columns come from contracts, so a key composed
// here matches one a route froze earlier.
const householdKey = (): string =>
  `concat_ws('|', ${HOUSEHOLD_KEY_RESIDENCE_COLUMNS.map(
    (name) => `upper(trim(coalesce(${col(name)}, '')))`,
  ).join(', ')})`

const normalizedLandline = (): string => {
  const landline = col('VoterTelephones_LandlineFormatted')
  const digits = `regexp_replace(${landline}, '[^0-9]', '')`
  return (
    `CASE WHEN length(${digits}) = 10 THEN ${digits} ` +
    `WHEN length(${digits}) = 11 AND left(${digits}, 1) = '1' ` +
    `THEN substring(${digits}, 2) ELSE NULL END`
  )
}

const PHONE_KEY_RE = /^\d{10}$/

// The cell numbers a text's phone list loads: one per distinct number, and
// only for a person with the state, city and zip Peerly geo-targets on
// (P2pPhoneListUploadService's hasGeoTargetableAddress), which the build
// checks before it dedupes, less the numbers opted out of texts. Those are
// inlined like idList's ids, since an org can hold more than the API binds;
// the ten-digit shape is checked here, where it makes inlining safe.
const geoTargetableCellPhone = (excludePhoneKeys: string[] = []): string => {
  const present = (column: string) => `nullif(${col(column)}, '') IS NOT NULL`
  const cell = col('VoterTelephones_CellPhoneFormatted')
  const excluded = excludePhoneKeys.map((key) => {
    if (!PHONE_KEY_RE.test(key)) {
      throw new Error(`Refusing to inline a non-phone key: ${key}`)
    }
    return `'${key}'`
  })
  const notOptedOut = excluded.length
    ? ` AND right(regexp_replace(${cell}, '[^0-9]', ''), 10)` +
      ` NOT IN (${excluded.join(', ')})`
    : ''
  return (
    `CASE WHEN ${present('Residence_Addresses_State')}` +
    ` AND ${present('Residence_Addresses_City')}` +
    ` AND ${present('Residence_Addresses_Zip')}` +
    notOptedOut +
    ` THEN nullif(${cell}, '') END`
  )
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// The one value-shaped exception to binding: an id set can carry up to
// MAX_ID_FILTER_VALUES entries per side, well past the API's 10,000-parameter
// ceiling, so these are interpolated. The uuid shape is re-checked HERE rather
// than trusted from the schema, so the thing that makes interpolation safe is
// enforced at the point of interpolation. Lowercased because the column is
// STRING and compares byte-exact, where Postgres compared as `uuid` and
// normalized case — an exclude set that matches nothing silently WIDENS an
// audience.
export const idList = (values: ReadonlyArray<string | number>): string =>
  values
    .map((value) => {
      const id = String(value).toLowerCase()
      if (!UUID_RE.test(id)) {
        throw new Error(`Refusing to inline a non-uuid id: ${String(value)}`)
      }
      return `'${id}'`
    })
    .join(', ')

const num = (value: string | number): number => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Non-finite numeric filter value: ${String(value)}`)
  }
  return parsed
}

export type DbxDistrict = {
  districtId: string
  dataset: PeopleDataset
  table: string
  state: string
  districtType: string
  districtName: string
  useVoterOnlyPath: boolean
}

// A string literal inlined into the statement, for the few values a table
// expression has to carry and so cannot bind. Backslash is Spark's escape
// character while spark.sql.parser.escapedStringLiterals is false (the
// default); a doubled quote would concatenate two literals instead.
const stringLiteral = (value: string): string =>
  `'${value.replace(/[\\']/g, '\\$&')}'`

// Contact values an upload supplies win over L2's; names stay L2's for a
// matched person, who matched on name. A resident's own sign-up wins over
// both, per column.
const UPLOAD_FIRST_COLUMNS = [
  ['VoterTelephones_CellPhoneFormatted', 'cell_phone'],
  ['VoterTelephones_LandlineFormatted', 'landline'],
  ['Residence_Addresses_AddressLine', 'address_line'],
  ['Residence_Addresses_City', 'city'],
  ['Residence_Addresses_Zip', 'zip'],
] as const

// The district's people FULL OUTER JOIN the org's imported contacts and its
// residents, as the table every builder reads. One join over the
// district-filtered base, never a UNION: a union over the mart's ~1,000
// columns doubled compile time. The district's State and district column are
// written onto every row only for the org's own district, which is where its
// new people belong; any other district drops new people and reads those
// columns from L2, so an imported person with no L2 row there falls out of the
// scope filter.
//
// `ContactSource` ('l2' | 'imported' | 'residentSignup') is the create source
// of the record: `l2` when the voter file holds the person, `imported` when an
// upload minted their id, `residentSignup` when a civic panel sign-up did. A
// sign-up or upload that matched an L2 person is still `l2`. `ContactIsNew` is
// derived from it (`source <> 'l2'`), never a fact of its own, so a resident
// who matched an L2 voter is not a new contact.
//
// The overlay side is read straight from gp-api's Postgres through Lakehouse
// Federation, not through the dbt `gp_api_contact_overlay` view: one repo owns
// the read. The upload branch is the same fold the view ran
// (`max_by(... upload_order)` per (organization_slug, person_id), `is_new`
// ANDed across a person's rows), and the org predicate is inlined into every
// federated branch, on each table that carries `organization_slug`, so it
// reaches both scans.
//
// Two branches, narrowed by the two flags, because the orgs those two serve
// are gated by different feature flags: an office whose only reason to join is
// its residents must not see an upload's values or a person only an import
// added, which its `serve-import-contacts` flag is off for.
//
// - uploads: contact_upload_match JOIN contact_upload on upload_id and
//   organization_slug, folded to one row per person.
// - residents: civic_panel_membership -> managed_civic_panel
//   (organization_slug) -> user -> resident_profile. A resident holds no
//   organization membership; the panel carries the office.
//
// Precedence per column: a resident's own sign-up first, then an upload, then
// L2, for email, phone, address line, city and zip. A resident's typed name
// wins over L2 and an upload; an upload's name still only fills a blank L2
// name, as it always did for a matched person. A resident has no landline, so
// a landline stays an upload's or L2's.
export const contactOverlayTable = (
  district: Omit<DbxDistrict, 'table'>,
  personIdMarker?: string,
  options?: { bind: Bag['bind']; includeUploadMarker?: true },
): string => {
  const { dataset } = district
  const orgSlug = dataset.overlayOrgSlug
  if (orgSlug === undefined) return peopleTable(dataset)
  const uploads = dataset.overlayUploads === true
  const residents = dataset.residentLayer === true
  if (!uploads && !residents) return peopleTable(dataset)
  const ownDistrict = district.districtId === dataset.overlayDistrictId
  const value = options?.bind ?? stringLiteral
  const state = value(district.state)
  const org = value(orgSlug)
  const scope: Array<[string, string]> = district.useVoterOnlyPath
    ? [['State', state]]
    : [
        ['State', state],
        [district.districtType, value(district.districtName)],
      ]
  const replaced = new Map<string, string>(ownDistrict ? scope : [])
  const replace = (column: string, expression: string) => {
    if (!replaced.has(column)) replaced.set(column, expression)
  }
  const onePerson = (column: string): string =>
    personIdMarker === undefined ? '' : ` AND ${column} = ${personIdMarker}`
  const uploadCol = (field: string): string => `o.${ident(`upload_${field}`)}`
  const residentCol = (field: string): string =>
    `o.${ident(`resident_${field}`)}`
  // A resident has no landline, so a landline stays an upload's or L2's.
  const contactColumn = (column: string, field: string): string => {
    const sources = [
      ...(residents && field !== 'landline' ? [residentCol(field)] : []),
      ...(uploads ? [uploadCol(field)] : []),
    ]
    return sources.length === 0
      ? `b.${ident(column)}`
      : `coalesce(${[...sources, `b.${ident(column)}`].join(', ')})`
  }
  // A resident's typed name wins over L2 and an upload; an upload's name keeps
  // filling only a blank L2 name.
  const nameColumn = (column: string, field: string): string => {
    if (residents && uploads)
      return `coalesce(${residentCol(field)}, b.${ident(column)}, ${uploadCol(field)})`
    if (residents) return `coalesce(${residentCol(field)}, b.${ident(column)})`
    if (uploads) return `coalesce(b.${ident(column)}, ${uploadCol(field)})`
    return `b.${ident(column)}`
  }
  replace('id', 'coalesce(b.`id`, o.`id`)')
  replace('FirstName', nameColumn('FirstName', 'first_name'))
  replace('LastName', nameColumn('LastName', 'last_name'))
  // An org that may not read uploads keeps L2's value even where L2 has none:
  // a fallback would still hand it an upload's number for a person L2 left
  // blank, which is the leak the flag exists to prevent.
  for (const [column, field] of UPLOAD_FIRST_COLUMNS) {
    replace(column, contactColumn(column, field))
  }
  replace(
    'Residence_Addresses_State',
    `coalesce(b.\`Residence_Addresses_State\`, ${state})`,
  )
  const email = residents
    ? uploads
      ? `coalesce(${residentCol('email')}, ${uploadCol('email')})`
      : residentCol('email')
    : uploads
      ? uploadCol('email')
      : 'CAST(NULL AS STRING)'
  const residentSignup = stringLiteral('residentSignup')
  // What the join may say a person is. An org that may not read its uploads
  // cannot call a person imported either, so its only sources are the file and
  // a resident sign-up. A base row means the voter file holds the person, so
  // the minted source only applies to someone the join minted an id for, which
  // is only known once both sides have met, hence the decision here.
  const source = residents
    ? `CASE WHEN b.${ident('id')} IS NOT NULL THEN ${stringLiteral('l2')}` +
      ` WHEN o.${ident('is_resident')} THEN ${residentSignup}` +
      (uploads
        ? ` WHEN coalesce(o.${ident('is_new')}, false)` +
          ` THEN ${stringLiteral('imported')}`
        : '') +
      ` ELSE ${stringLiteral('l2')} END`
    : `CASE WHEN b.${ident('id')} IS NOT NULL THEN ${stringLiteral('l2')}` +
      ` WHEN coalesce(o.${ident('is_new')}, false)` +
      ` THEN ${stringLiteral('imported')}` +
      ` ELSE ${stringLiteral('l2')} END`
  // Derived from the source: a person the overlay minted an id for, and so one
  // the voter file does not hold.
  const minted = residents
    ? uploads
      ? `(o.${ident('is_resident')} OR coalesce(o.${ident('is_new')}, false))`
      : `o.${ident('is_resident')}`
    : `coalesce(o.${ident('is_new')}, false)`
  const contactIsNew = `(b.${ident('id')} IS NULL AND ${minted})`
  // A resident row carries an id in the overlay too, so presence cannot mean
  // "uploaded": the marker excludes a resident's row.
  const uploadedMarker = !uploads
    ? 'false'
    : residents
      ? `(o.${ident('id')} IS NOT NULL AND NOT o.${ident('is_resident')})`
      : `(o.${ident('id')} IS NOT NULL)`
  const projection = [
    `b.* EXCEPT (${[...replaced.keys()].map(ident).join(', ')})`,
    ...[...replaced].map(
      ([column, expression]) => `${expression} AS ${ident(column)}`,
    ),
    `${email} AS ${ident('Email')}`,
    `${contactIsNew} AS ${ident('ContactIsNew')}`,
    `${source} AS ${ident('ContactSource')}`,
    ...(options?.includeUploadMarker
      ? [`${uploadedMarker} AS ${ident('OnUploadedList')}`]
      : []),
  ].join(', ')
  const base =
    `SELECT * FROM ${peopleTable(dataset)}` +
    ` WHERE ${scope.map(([column, value]) => `${ident(column)} = ${value}`).join(' AND ')}` +
    (personIdMarker === undefined ? '' : ` AND \`id\` = ${personIdMarker}`)

  // The upload fold the dbt view ran, with the org predicate on both federated
  // tables that carry organization_slug.
  const uploadFold =
    `SELECT matches.person_id AS id,` +
    ` bool_and(matches.is_new_person) AS is_new,` +
    ` max_by(matches.first_name, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.first_name IS NOT NULL) AS first_name,` +
    ` max_by(matches.last_name, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.last_name IS NOT NULL) AS last_name,` +
    ` max_by(matches.email, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.email IS NOT NULL) AS email,` +
    ` max_by(matches.cell_phone, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.cell_phone IS NOT NULL) AS cell_phone,` +
    ` max_by(matches.landline, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.landline IS NOT NULL) AS landline,` +
    ` max_by(matches.address_line, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.address_line IS NOT NULL) AS address_line,` +
    ` max_by(matches.city, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.city IS NOT NULL) AS city,` +
    ` max_by(matches.zip, struct(uploads.created_at, matches.row_index)) FILTER (WHERE matches.zip IS NOT NULL) AS zip` +
    ` FROM ${federatedTable('contact_upload_match')} matches` +
    ` INNER JOIN ${federatedTable('contact_upload')} uploads` +
    ` ON matches.upload_id = uploads.id` +
    ` AND matches.organization_slug = uploads.organization_slug` +
    ` WHERE matches.person_id IS NOT NULL` +
    ` AND matches.organization_slug = ${org}` +
    ` AND uploads.organization_slug = ${org}` +
    onePerson('matches.person_id') +
    ` GROUP BY matches.person_id`

  // The resident branch. The org predicate lands on the one table that carries
  // organization_slug (a managed_civic_panel), and the resident's line appends
  // addressLine2 only when it is non-empty.
  //
  // `m.consent_accepted_at IS NOT NULL` is load-bearing: `resident_person_id`
  // is set once per user (globally) while consent is per panel, so a resident
  // who agreed for office A and later took a seat on office B would otherwise
  // be shared with B without ever agreeing to it. Only a consented seat is a
  // resident row for this office.
  //
  // `user.phone` is Clerk's E.164 (e.g. `+16165550142`); every other reader of
  // the cell column expects the L2 shape `(616) 555-0142`, so the phone is
  // normalised to it here and null when it is not a resolvable 10-digit US
  // number.
  const residentDigits = `regexp_replace(u.phone, '[^0-9]', '')`
  const residentLocal = `right(${residentDigits}, 10)`
  const residentCellPhone =
    `CASE WHEN (length(${residentDigits}) = 10` +
    ` OR (length(${residentDigits}) = 11 AND left(${residentDigits}, 1) = '1'))` +
    ` AND ${residentLocal} RLIKE '^[2-9][0-9]{2}[2-9][0-9]{6}$'` +
    ` THEN concat('(', substring(${residentLocal}, 1, 3), ') ',` +
    ` substring(${residentLocal}, 4, 3), '-', substring(${residentLocal}, 7, 4))` +
    ` ELSE NULL END`
  const residentRows =
    `SELECT u.resident_person_id AS id,` +
    ` nullif(trim(u.first_name), '') AS first_name,` +
    ` nullif(trim(u.last_name), '') AS last_name,` +
    ` nullif(trim(u.email), '') AS email,` +
    ` ${residentCellPhone} AS cell_phone,` +
    ` nullif(trim(concat_ws(' ', rp.address_line1, nullif(trim(rp.address_line2), ''))), '') AS address_line,` +
    ` nullif(trim(rp.city), '') AS city,` +
    ` nullif(trim(rp.zip), '') AS zip` +
    ` FROM ${federatedTable('civic_panel_membership')} m` +
    ` INNER JOIN ${federatedTable('managed_civic_panel')} p` +
    ` ON p.id = m.civic_panel_id` +
    ` AND p.organization_slug = ${org}` +
    ` INNER JOIN ${federatedTable('user')} u` +
    ` ON u.id = m.user_id` +
    ` LEFT JOIN ${federatedTable('resident_profile')} rp` +
    ` ON rp.user_id = m.user_id` +
    ` WHERE u.resident_person_id IS NOT NULL` +
    ` AND m.consent_accepted_at IS NOT NULL` +
    onePerson('u.resident_person_id')

  let merged: string
  if (uploads && residents) {
    merged =
      `SELECT coalesce(up.id, r.id) AS id,` +
      ` CASE WHEN r.id IS NOT NULL THEN false ELSE coalesce(up.is_new, false) END AS is_new,` +
      ` (r.id IS NOT NULL) AS is_resident,` +
      ` r.first_name AS resident_first_name,` +
      ` r.last_name AS resident_last_name,` +
      ` r.email AS resident_email,` +
      ` r.cell_phone AS resident_cell_phone,` +
      ` r.address_line AS resident_address_line,` +
      ` r.city AS resident_city,` +
      ` r.zip AS resident_zip,` +
      ` up.first_name AS upload_first_name,` +
      ` up.last_name AS upload_last_name,` +
      ` up.email AS upload_email,` +
      ` up.cell_phone AS upload_cell_phone,` +
      ` up.landline AS upload_landline,` +
      ` up.address_line AS upload_address_line,` +
      ` up.city AS upload_city,` +
      ` up.zip AS upload_zip` +
      ` FROM (${uploadFold}) up` +
      ` FULL OUTER JOIN (${residentRows}) r ON r.id = up.id`
  } else if (uploads) {
    merged =
      `SELECT up.id AS id,` +
      ` coalesce(up.is_new, false) AS is_new,` +
      ` false AS is_resident,` +
      ` up.first_name AS upload_first_name,` +
      ` up.last_name AS upload_last_name,` +
      ` up.email AS upload_email,` +
      ` up.cell_phone AS upload_cell_phone,` +
      ` up.landline AS upload_landline,` +
      ` up.address_line AS upload_address_line,` +
      ` up.city AS upload_city,` +
      ` up.zip AS upload_zip` +
      ` FROM (${uploadFold}) up`
  } else {
    merged =
      `SELECT r.id AS id,` +
      ` false AS is_new,` +
      ` true AS is_resident,` +
      ` r.first_name AS resident_first_name,` +
      ` r.last_name AS resident_last_name,` +
      ` r.email AS resident_email,` +
      ` r.cell_phone AS resident_cell_phone,` +
      ` r.address_line AS resident_address_line,` +
      ` r.city AS resident_city,` +
      ` r.zip AS resident_zip` +
      ` FROM (${residentRows}) r`
  }
  const overlay = ownDistrict
    ? `(${merged})`
    : `(SELECT * FROM (${merged}) m WHERE NOT m.is_new)`
  return (
    `(SELECT ${projection} FROM (${base}) b` +
    ` FULL OUTER JOIN ${overlay} o ON o.\`id\` = b.\`id\`)`
  )
}

// Neither column exists without the overlay, so a read without it projects
// what a person with no imported contact and no resident sign-up carries.
const NO_OVERLAY_COLUMNS = new Map<string, string>([
  ['Email', 'CAST(NULL AS STRING)'],
  ['ContactIsNew', 'false'],
  ['ContactSource', stringLiteral('l2')],
])

// gp_api_voters has no Registered_Voter column: everyone in it is
// registered, except a person the overlay minted an id for, whom no file
// holds.
const registeredVoterSql = (district: DbxDistrict): string => {
  if (district.dataset.base === 'constituents') return col('Registered_Voter')
  return district.dataset.overlayOrgSlug === undefined
    ? 'true'
    : `if(${col('ContactIsNew')}, CAST(NULL AS BOOLEAN), true)`
}

const projectColumn = (district: DbxDistrict, column: string): string => {
  if (column === 'Registered_Voter') {
    return `${registeredVoterSql(district)} AS ${ident(column)}`
  }
  const absent =
    district.dataset.overlayOrgSlug === undefined
      ? NO_OVERLAY_COLUMNS.get(column)
      : undefined
  return `${absent ?? col(column)} AS ${ident(column)}`
}

export type DbxScopeArgs = {
  district: DbxDistrict
  filters: FilterData
  search?: string
  idOverrides?: IdOverrides
  contactsMadeIdOverrides?: IdOverrides
  affinityColumn?: AffinityColumn
}

const hasIdOverrides = (
  idOverrides: IdOverrides | undefined,
): idOverrides is IdOverrides =>
  !!idOverrides &&
  ((idOverrides.include?.length ?? 0) > 0 ||
    (idOverrides.exclude?.length ?? 0) > 0)

// The reachable side of the four has-phone/has-address filter keys, as bare
// expressions. buildListDetailAggregatesSql counts on these directly, so a
// reachability tile and a list built from the same filter key compile to the
// identical predicate and cannot drift apart.
const isPresentSql = (field: string): string => `${col(field)} IS NOT NULL`

// Email exists only on the imported-contact overlay. A read without it has
// no column to test, and no one in it has an email.
const emailPresentSql = (hasContactOverlay: boolean): string =>
  hasContactOverlay ? isPresentSql('Email') : 'FALSE'

const buildHasEmailFilter = (
  hasContactOverlay: boolean,
  op?: FilterOperator,
): string | null => {
  if (!op || op.operator !== 'is') return null
  if (op.value === 'not_null') return emailPresentSql(hasContactOverlay)
  if (op.value === 'null') {
    return hasContactOverlay ? `${col('Email')} IS NULL` : 'TRUE'
  }
  return null
}

const newContactSql = (): string => `coalesce(${col('ContactIsNew')}, false)`

// voterFile is everyone the voter file holds, imported everyone it does not
// (ContactIsNew is derived from ContactSource, so this includes resident
// sign-ups), residentSignup the people who signed themselves up for this org.
// Every resident sign-up is a new contact here, so voterFile with
// residentSignup is just voterFile and imported with residentSignup is just
// imported; voterFile with imported covers everyone. Without the overlay
// everyone is in the voter file and nobody is a new contact, so either alone
// matches no one rather than erroring.
const buildSourceFilter = (
  hasContactOverlay: boolean,
  op?: FilterOperator,
): string | null => {
  if (!op || op.operator !== 'in') return null
  const picked = (op.values ?? [])
    .map(String)
    .filter((value) =>
      (PEOPLE_FILTER_SOURCES as readonly string[]).includes(value),
    )
  if (picked.length === 0) return null
  if (!hasContactOverlay) {
    return picked.includes('voterFile') ? null : 'FALSE'
  }
  const voterFile = picked.includes('voterFile')
  const imported = picked.includes('imported')
  if (voterFile && imported) return null
  if (voterFile) return `NOT ${newContactSql()}`
  if (imported) return newContactSql()
  if (picked.includes('residentSignup')) {
    return `${col('ContactSource')} = ${stringLiteral('residentSignup')}`
  }
  return null
}

const anyPhonePresentSql = (): string =>
  `(${isPresentSql('VoterTelephones_CellPhoneFormatted')}` +
  ` OR ${isPresentSql('VoterTelephones_LandlineFormatted')})`

const addressPresentSql = (): string => {
  const target = col('Residence_Addresses_AddressLine')
  return `(${target} IS NOT NULL AND ${target} != '')`
}

const buildBooleanFilter = (
  field: string,
  op?: FilterOperator,
): string | null => {
  if (!op || op.operator !== 'is') return null
  if (op.value === 'not_null') return isPresentSql(field)
  if (op.value === 'null') return `${col(field)} IS NULL`
  return null
}

const buildHasAnyPhoneFilter = (op?: FilterOperator): string | null => {
  if (!op || op.operator !== 'is') return null
  if (op.value === 'not_null') return anyPhonePresentSql()
  if (op.value === 'null') {
    const cell = col('VoterTelephones_CellPhoneFormatted')
    const landline = col('VoterTelephones_LandlineFormatted')
    return `(${cell} IS NULL AND ${landline} IS NULL)`
  }
  return null
}

const buildHasAddressFilter = (op?: FilterOperator): string | null => {
  if (!op || op.operator !== 'is') return null
  if (op.value === 'not_null') return addressPresentSql()
  const target = col('Residence_Addresses_AddressLine')
  if (op.value === 'null') return `(${target} IS NULL OR ${target} = '')`
  return null
}

const buildFieldFilter = (
  bag: Bag,
  field: string,
  op?: FilterOperator,
): string | null => {
  if (!op) return null
  const target = col(field)
  if (op.operator === 'in' && op.values && op.values.length > 0) {
    const markers = op.values.map((value) => bag.bind(String(value)))
    return `${target} IN (${markers.join(', ')})`
  }
  if (op.operator === 'eq' && op.value !== undefined) {
    return `${target} = ${bag.bind(String(op.value))}`
  }
  if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'is' && op.value === 'null') {
    return `${target} IS NULL`
  }
  return null
}

const buildMappedFieldFilter = (
  bag: Bag,
  field: string,
  op: FilterOperator | undefined,
  mapValue: (value: string) => string | string[] | null,
): string | null => {
  if (!op) return null
  const target = col(field)
  if (op.operator === 'eq' && op.value) {
    const mapped = mapValue(String(op.value))
    if (mapped === null) return `${target} IS NULL`
    // A one-to-many mapping (homeowner's 'Yes' folding in Probable Home
    // Owner) needs an `in` clause even though the caller asked `eq`.
    return Array.isArray(mapped)
      ? buildFieldFilter(bag, field, { operator: 'in', values: mapped })
      : buildFieldFilter(bag, field, { ...op, value: mapped })
  }
  if (op.operator === 'in' && op.values && op.values.length > 0) {
    const original = op.values.map(String)
    const mappedResults = original.map(mapValue)
    const mapped = mappedResults.flatMap((value) =>
      value === null ? [] : Array.isArray(value) ? value : [value],
    )
    const hasNull = mappedResults.some((value) => value === null)
    if (hasNull && mapped.length > 0) {
      const sql = buildFieldFilter(bag, field, { ...op, values: mapped })
      if (sql) return `(${sql} OR ${target} IS NULL)`
    } else if (hasNull) {
      return `${target} IS NULL`
    } else if (mapped.length > 0) {
      return buildFieldFilter(bag, field, { ...op, values: mapped })
    }
  }
  return buildFieldFilter(bag, field, op)
}

// (County, Precinct) tuples, because a precinct number is only unique inside
// its county. An empty precinct side is the "Unknown" bucket the picker
// offers for voters with no precinct on file, and has to become IS NULL — a
// tuple comparison against '' would match nothing and silently drop those
// voters from a filter that explicitly asked for them.
const buildPrecinctFilter = (bag: Bag, op?: FilterOperator): string | null => {
  if (!op || op.operator !== 'in' || !op.values?.length) return null

  const county = col('County')
  const precinct = col('Precinct')
  const pairs: string[] = []
  const unknownCounties: string[] = []

  for (const value of op.values) {
    const { county: c, precinct: p } = decodePrecinctPair(String(value))
    if (p === '') {
      unknownCounties.push(`${county} = ${bag.bind(c)}`)
      continue
    }
    pairs.push(`(${bag.bind(c)}, ${bag.bind(p)})`)
  }

  const clauses: string[] = []
  if (pairs.length > 0) {
    clauses.push(`(${county}, ${precinct}) IN (${pairs.join(', ')})`)
  }
  for (const clause of unknownCounties) {
    clauses.push(`(${clause} AND ${precinct} IS NULL)`)
  }
  if (clauses.length === 0) return null
  return clauses.length === 1 ? clauses[0]! : `(${clauses.join(' OR ')})`
}

const buildBusinessOwnerFilter = (op?: FilterOperator): string | null => {
  if (!op) return null
  const target = col('Business_Owner')
  if (op.operator === 'eq' && op.value === 'Yes') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'eq' && op.value === 'Unknown') {
    return `${target} IS NULL`
  }
  if (op.operator === 'in' && op.values && op.values.length > 0) {
    const values = op.values.map(String)
    const hasYes = values.includes('Yes')
    const hasUnknown = values.includes('Unknown')
    if (hasYes && hasUnknown) return null
    if (hasYes) return `${target} IS NOT NULL`
    if (hasUnknown) return `${target} IS NULL`
  }
  if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'is' && op.value === 'null') return `${target} IS NULL`
  return null
}

// The experiment's columns exist only on the voter table, so a constituents
// query always reads the default column, whatever the organization resolved.
const affinityColumnForDataset = (
  args: Pick<DbxScopeArgs, 'district' | 'affinityColumn'>,
): AffinityColumn | undefined =>
  args.district.dataset.base === 'constituents'
    ? undefined
    : args.affinityColumn

// Every affinity column is a BOOLEAN set on every voter, so this compares
// against a boolean literal instead of taking the presence-check path every
// other has-* filter uses: `IS NOT NULL` there would match all 219M voters and
// silently un-filter the request. Voter_Independent_Affinity is NULL on the
// consumer-only rows of the constituents table, which neither literal matches.
// Selecting both values is likewise no constraint at all, so it returns null
// rather than an always-true clause.
const buildIndependentAffinityFilter = (
  op?: FilterOperator,
  column: AffinityColumn = DEFAULT_AFFINITY_COLUMN,
): string | null => {
  if (!op) return null
  if (!AFFINITY_COLUMNS.includes(column)) {
    throw new Error(`Refusing to filter on an unknown affinity column`)
  }
  const target = col(column)
  const selected =
    op.operator === 'in' && op.values
      ? op.values.map(String)
      : op.operator === 'eq' && op.value !== undefined
        ? [String(op.value)]
        : []
  const hasYes = selected.includes('Yes')
  const hasNo = selected.includes('No')
  if (hasYes && hasNo) return null
  if (hasYes) return `${target} = TRUE`
  if (hasNo) return `${target} = FALSE`
  if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'is' && op.value === 'null') return `${target} IS NULL`
  return null
}

// L2's early and absentee voters for the current general, rebuilt daily
// from an upload, apart from the monthly voter table so the filter tracks
// returns as they come in. Same ids as both people tables; a consumer-only
// constituent is never in it.
const EARLY_ABSENTEE_VOTED_TABLE = TABLE('gp_api_voter_eav_general_2026')

// The membership test against that table, joined by sort-merge. Left to its
// own estimate Spark broadcasts the table, and once it holds enough ids the
// broadcast no longer fits an executor (EXECUTOR_BROADCAST_JOIN_OOM, 1.5 GiB
// relation, ENG-11522). A merge join has no such ceiling.
//
// Cut to the district's state by L2's id, which is `LAL` + the state code
// (all 47M rows agree with gp_api_voters.State). The table has no State column
// and the merge join reads every row it is given, so unscoped each read
// sort-merged the whole country: nine turfs saved together ran 8-11s and
// outran the 10s inline wait, where scoped they ran 3.5-6s (ENG-12000). The
// code is inlined rather than bound so callers' parameter order is unchanged,
// which is why it must be exactly two capital letters; anything else falls back
// to the unscoped read, which is slower but still correct.
const earlyAbsenteeStateClause = (state?: string): string | null =>
  state && /^[A-Z]{2}$/.test(state)
    ? `eav.LALVOTERID LIKE 'LAL${state}%'`
    : null

const earlyAbsenteeVotedIdsSql = (state?: string): string => {
  const scope = earlyAbsenteeStateClause(state)
  return `SELECT /*+ MERGE(eav) */ eav.id FROM ${EARLY_ABSENTEE_VOTED_TABLE} eav${scope ? ` WHERE ${scope}` : ''}`
}

// "Voted in election": L2's early and absentee voters OR the people the
// campaign recorded as already voted. The campaign half is resolved in
// Postgres and arrives as a sibling id set, which is why this one clause
// reads two filter keys: an OR across the two sources cannot be split into
// independently AND-ed filters.
const buildVotedInElectionFilter = (
  op: FilterOperator | undefined,
  reportedIdsOp: FilterOperator | undefined,
  state?: string,
): string | null => {
  if (!op) return null
  const selected =
    op.operator === 'in' && op.values
      ? op.values.map(String)
      : op.operator === 'eq' && op.value !== undefined
        ? [String(op.value)]
        : []
  const hasYes = selected.includes('Yes')
  const hasNo = selected.includes('No')
  if (hasYes === hasNo) return null
  const reported =
    reportedIdsOp?.operator === 'in' && reportedIdsOp.values?.length
      ? idList(reportedIdsOp.values)
      : null
  if (hasYes) {
    const l2 = `${col('id')} IN (${earlyAbsenteeVotedIdsSql(state)})`
    return reported ? `(${l2} OR ${col('id')} IN (${reported}))` : l2
  }
  // NOT EXISTS rather than NOT IN: NOT IN becomes a null-aware anti join, which
  // Spark can only run as a broadcast, so the merge hint would be ignored.
  // voter ids are never null, so the two exclude the same people.
  const scope = earlyAbsenteeStateClause(state)
  const l2 = `NOT EXISTS (SELECT /*+ MERGE(eav) */ 1 FROM ${EARLY_ABSENTEE_VOTED_TABLE} eav WHERE eav.id = ${col('id')}${scope ? ` AND ${scope}` : ''})`
  return reported ? `(${l2} AND ${col('id')} NOT IN (${reported}))` : l2
}

const buildLanguageFilter = (bag: Bag, op?: FilterOperator): string | null => {
  if (!op) return null
  const target = col('Language_Code')
  if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'is' && op.value === 'null') return `${target} IS NULL`

  const values =
    op.operator === 'in' && op.values
      ? op.values.map(String)
      : op.operator === 'eq' && op.value
        ? [String(op.value)]
        : []
  if (values.length === 0) return null

  const hasEnglish = values.includes('English')
  const hasSpanish = values.includes('Spanish')
  const hasOther = values.includes('Other')
  const hasUnknown = values.includes('Unknown')
  // Every value selected is no filter at all. This has to count FOUR now —
  // left at three, selecting all four would match the short-circuit and
  // silently drop the filter, which is the widest possible way to get a
  // filter wrong.
  if (hasEnglish && hasSpanish && hasOther && hasUnknown) return null

  const conditions: string[] = []
  if (hasEnglish) conditions.push(`${target} = ${bag.bind('English')}`)
  if (hasSpanish) conditions.push(`${target} = ${bag.bind('Spanish')}`)
  if (hasOther) {
    // 'Other' is now strictly "a language we have, that is not one of the two
    // we name". It used to carry `OR ... IS NULL` as well, so it also
    // returned everyone whose language was never recorded — most of a
    // district, reported by QA as roughly 60%. `Language_Code` is nullable
    // with no sentinel, so the missing case is a true NULL and belongs to
    // 'Unknown' below. The door-knocking resident path (voterDoorKnocking)
    // already drew this line; this brings the filter into agreement with it.
    const known = [bag.bind('English'), bag.bind('Spanish')].join(', ')
    conditions.push(`(${target} NOT IN (${known}) AND ${target} IS NOT NULL)`)
  }
  if (hasUnknown) conditions.push(`${target} IS NULL`)
  return `(${conditions.join(' OR ')})`
}

const buildPartyValuePredicate = (
  bag: Bag,
  value: string,
  contactOverlay: boolean,
): string | null => {
  const target = col('Parties_Description')
  if (value === POLITICAL_PARTY_OTHER) {
    const known = ALL_KNOWN_PARTY_VALUES.map((party) => bag.bind(party))
    const other = `(${target} IS NULL OR ${target} NOT IN (${known.join(', ')}))`
    // A voter-file person with no party is Other; a person only an import
    // added has no voter-file party at all, so is unknown.
    return contactOverlay ? `(${other} AND NOT ${col('ContactIsNew')})` : other
  }
  if ((RULED_POLITICAL_PARTIES as readonly string[]).includes(value)) {
    // The includes() check above confirms membership at runtime; TS cannot
    // narrow a plain string to the literal union from Array#includes.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const party = value as RuledParty
    const exact = POLITICAL_PARTY_EXACT_VALUES[party].map((v) => bag.bind(v))
    return `${target} IN (${exact.join(', ')})`
  }
  return null
}

const buildPoliticalPartyFilter = (
  bag: Bag,
  contactOverlay: boolean,
  op?: FilterOperator,
): string | null => {
  if (!op) return null
  const target = col('Parties_Description')
  if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  }
  if (op.operator === 'is' && op.value === 'null') return `${target} IS NULL`

  const selected =
    op.operator === 'in' && op.values
      ? op.values.map(String)
      : op.operator === 'eq' && op.value !== undefined
        ? [String(op.value)]
        : []
  const predicates = selected
    .map((value) => buildPartyValuePredicate(bag, value, contactOverlay))
    .filter((predicate): predicate is string => predicate !== null)
  if (predicates.length === 0) return null
  return `(${predicates.join(' OR ')})`
}

const buildNumericFilter = (
  bag: Bag,
  field: string,
  op?: FilterOperator,
): string | null => {
  if (!op) return null
  const target = col(field)
  let base: string | null = null

  const bindInt = (value: string | number): string =>
    bag.bind(num(value), 'INT')

  if (op.operator === 'in' && op.values && op.values.length > 0) {
    // Rounded to mirror the Postgres path's `::integer[]` cast. Both numeric
    // columns are non-negative, so half-away-from-zero and Math.round agree.
    const markers = op.values.map((value) =>
      bag.bind(Math.round(num(value)), 'INT'),
    )
    base = `${target} IN (${markers.join(', ')})`
  } else if (op.operator === 'eq' && op.value !== undefined) {
    base = `${target} = ${bindInt(op.value)}`
  } else if (
    op.operator === 'range' &&
    op.gte !== undefined &&
    op.lte !== undefined
  ) {
    base = `${target} >= ${bindInt(op.gte)} AND ${target} <= ${bindInt(op.lte)}`
  } else if (op.operator === 'gte' && op.value !== undefined) {
    base = `${target} >= ${bindInt(op.value)}`
  } else if (op.operator === 'lte' && op.value !== undefined) {
    base = `${target} <= ${bindInt(op.value)}`
  } else if (op.operator === 'or' && op.orRanges) {
    const orClauses = op.orRanges
      .map((range) => {
        const hasGte = range.gte !== undefined && range.gte !== null
        const hasLte = range.lte !== undefined && range.lte !== null
        if (hasGte && hasLte) {
          return (
            `(${target} >= ${bindInt(range.gte ?? 0)}` +
            ` AND ${target} <= ${bindInt(range.lte ?? 0)})`
          )
        }
        if (hasGte) return `${target} >= ${bindInt(range.gte ?? 0)}`
        if (hasLte) return `${target} <= ${bindInt(range.lte ?? 0)}`
        return null
      })
      .filter((clause): clause is string => clause !== null)
    if (orClauses.length > 0) {
      base = `(${orClauses.join(' OR ')})`
    } else if (op.includeNull) {
      return `${target} IS NULL`
    }
  } else if (op.operator === 'is' && op.value === 'not_null') {
    return `${target} IS NOT NULL`
  } else if (op.operator === 'is' && op.value === 'null') {
    return `${target} IS NULL`
  }

  if (base && op.includeNull) return `(${base} OR ${target} IS NULL)`
  return base
}

// The whole id set is inlined rather than bound: the Statement Execution API
// has no array parameter type. MAX_ID_FILTER_VALUES (200k per set, and
// IdOverridesSchema allows that per side) is what bounds the size, and the
// statement client enforces the API's 16 MiB ceiling on the result.
//
// Ids are lowercased because the comparison here is on STRING, not uuid: the
// Postgres path casts to `::uuid[]`, which normalizes case, so an uppercase id
// that matched there would match nothing here — and an exclude set that
// matches nothing silently WIDENS the audience.
const buildIdFilter = (op?: FilterOperator): string | null => {
  if (!op) return null
  if (
    (op.operator === 'in' || op.operator === 'notIn') &&
    op.values &&
    op.values.length > 0
  ) {
    const ids = idList(op.values)
    return op.operator === 'in'
      ? `${col('id')} IN (${ids})`
      : `${col('id')} NOT IN (${ids})`
  }
  return null
}

// The override pair wraps ONLY the clause it is scoped to, never the whole
// conjunction, so every other filter still applies to an override-included
// person.
const composeIdOverridesClause = (
  baseClause: string | null,
  idOverrides: IdOverrides,
): string => {
  const base = baseClause ?? 'TRUE'
  const scoped = idOverrides.exclude?.length
    ? `(${base} AND ${col('id')} NOT IN (${idList(idOverrides.exclude)}))`
    : base
  return idOverrides.include?.length
    ? `(${scoped} OR ${col('id')} IN (${idList(idOverrides.include)}))`
    : scoped
}

export const buildVoterFiltersSql = (
  bag: Bag,
  filterData: FilterData,
  idOverrides?: IdOverrides,
  contactsMadeIdOverrides?: IdOverrides,
  affinityColumn?: AffinityColumn,
  contactOverlay = false,
  // The district's state, which scopes the early/absentee read.
  state?: string,
): string | null => {
  const { filters, filterOperators } = filterData
  const andClauses: string[] = []

  if (hasIdOverrides(contactsMadeIdOverrides)) {
    andClauses.push(composeIdOverridesClause(null, contactsMadeIdOverrides))
  }

  for (const filter of filters) {
    const op = filterOperators[filter]
    let sql: string | null = null
    switch (filter) {
      case 'hasCellPhone':
        sql = buildBooleanFilter('VoterTelephones_CellPhoneFormatted', op)
        break
      case 'hasLandline':
        sql = buildBooleanFilter('VoterTelephones_LandlineFormatted', op)
        break
      case 'hasAnyPhone':
        sql = buildHasAnyPhoneFilter(op)
        break
      case 'hasAddress':
        sql = buildHasAddressFilter(op)
        break
      case 'hasEmail':
        sql = buildHasEmailFilter(contactOverlay, op)
        break
      case 'id':
        sql = buildIdFilter(op)
        break
      case 'maritalStatus':
        sql = buildMappedFieldFilter(
          bag,
          'Marital_Status',
          op,
          VALUE_MAPPERS.maritalStatus,
        )
        break
      case 'veteranStatus':
        sql = buildMappedFieldFilter(
          bag,
          'Veteran_Status',
          op,
          VALUE_MAPPERS.veteranStatus,
        )
        break
      case 'educationLevel':
        sql = buildMappedFieldFilter(
          bag,
          'Education_Of_Person',
          op,
          VALUE_MAPPERS.educationLevel,
        )
        break
      case 'ethnicity':
        sql = buildMappedFieldFilter(
          bag,
          'EthnicGroups_EthnicGroup1Desc',
          op,
          VALUE_MAPPERS.ethnicity,
        )
        break
      case 'businessOwner':
        sql = buildBusinessOwnerFilter(op)
        break
      case 'presenceOfChildren':
        sql = buildMappedFieldFilter(
          bag,
          'Presence_Of_Children',
          op,
          VALUE_MAPPERS.presenceOfChildren,
        )
        break
      case 'homeowner':
        sql = buildMappedFieldFilter(
          bag,
          'Homeowner_Probability_Model',
          op,
          VALUE_MAPPERS.homeowner,
        )
        break
      case 'language':
        sql = buildLanguageFilter(bag, op)
        break
      case 'ideology':
        sql = buildMappedFieldFilter(
          bag,
          'hf_ideology_general',
          op,
          VALUE_MAPPERS.ideology,
        )
        break
      case 'independentAffinity':
        sql = buildIndependentAffinityFilter(op, affinityColumn)
        break
      case 'votedInElection':
        sql = buildVotedInElectionFilter(
          op,
          filterOperators.votedInElectionReportedIds,
          state,
        )
        break
      case 'votedInElectionReportedIds':
        // Applied inside votedInElection; alone it constrains nothing.
        break
      case 'estimatedIncomeAmountInt':
        sql = buildNumericFilter(bag, 'Estimated_Income_Amount_Int', op)
        break
      case 'voterStatus': {
        const statusClause = buildFieldFilter(bag, 'Voter_Status', op)
        // A row with no Voter_Status at all (consumer-only constituents)
        // is Unknown too, the same way packEncoder shades it.
        const selectsUnknown =
          op?.operator === 'eq'
            ? op.value === 'Unknown'
            : op?.operator === 'in' &&
              !!op.values?.map(String).includes('Unknown')
        const voterStatusClause =
          statusClause && selectsUnknown
            ? `(${statusClause} OR ${col('Voter_Status')} IS NULL)`
            : statusClause
        sql = hasIdOverrides(idOverrides)
          ? composeIdOverridesClause(voterStatusClause, idOverrides)
          : voterStatusClause
        break
      }
      case 'earlyVoteStatus': {
        // Filter values arrive in the product's Title Case; the column is
        // sentence case (earlyVoteStatus.ts).
        const martOp: FilterOperator | undefined =
          op?.operator === 'in'
            ? {
                ...op,
                values: op.values?.map((value) =>
                  earlyVoteStatusToMart(String(value)),
                ),
              }
            : op?.operator === 'eq' && op.value !== undefined
              ? { ...op, value: earlyVoteStatusToMart(String(op.value)) }
              : op
        const statusClause = buildFieldFilter(bag, 'Early_Vote_Status', martOp)
        // Consumer-only constituents carry no score at all; they are Unknown
        // too, as with Voter_Status above.
        const selectsUnknown =
          op?.operator === 'eq'
            ? op.value === 'Unknown'
            : op?.operator === 'in' &&
              !!op.values?.map(String).includes('Unknown')
        sql =
          statusClause && selectsUnknown
            ? `(${statusClause} OR ${col('Early_Vote_Status')} IS NULL)`
            : statusClause
        break
      }
      case 'politicalParty':
        sql = buildPoliticalPartyFilter(bag, contactOverlay, op)
        break
      case 'gender':
        sql = buildMappedFieldFilter(bag, 'Gender', op, VALUE_MAPPERS.gender)
        break
      case 'ageInt':
        sql = buildNumericFilter(bag, 'Age_Int', op)
        break
      case 'precinct':
        sql = buildPrecinctFilter(bag, op)
        break
      case 'source':
        sql = buildSourceFilter(contactOverlay, op)
        break
    }
    if (sql) andClauses.push(sql)
  }

  if (andClauses.length === 0) return null
  return andClauses.join(' AND ')
}

export const getNormalizedPhoneNumber = (phone: string): string | null => {
  if (!/^\d+$/.test(phone)) return null
  if (![11, 10].includes(phone.length)) return null
  const digits =
    phone.length === 11 && phone.startsWith('1') ? phone.slice(1) : phone
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
}

// `lower(col) LIKE` rather than isearch(): the latter is equally fast but its
// only documentation sits inside a Beta feature page, so we take no
// dependency on it.
//
// The doubled backslash in `ESCAPE '\\'` is deliberate — it renders as a
// one-character escape only while spark.sql.parser.escapedStringLiterals is
// false, which is the default. Do not "simplify" it to a single backslash.
export const buildSearchSql = (
  bag: Bag,
  search: string,
  district: DbxDistrict,
): string | null => {
  const trimmed = search.trim()
  if (!trimmed) return null

  if (trimmed.includes('@') && district.dataset.overlayOrgSlug !== undefined) {
    return `lower(${col('Email')}) = lower(${bag.bind(trimmed)})`
  }

  const phone = getNormalizedPhoneNumber(trimmed)
  if (phone) {
    const marker = bag.bind(phone)
    return (
      `(${col('VoterTelephones_CellPhoneFormatted')} = ${marker}` +
      ` OR ${col('VoterTelephones_LandlineFormatted')} = ${marker})`
    )
  }

  const clauses = trimmed
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const escaped = token.toLowerCase().replace(/[%_\\]/g, '\\$&')
      const pattern =
        token.length >= MIN_SUBSTRING_TOKEN_LENGTH
          ? `%${escaped}%`
          : `${escaped}%`
      const marker = bag.bind(pattern)
      return (
        `(lower(${col('FirstName')}) LIKE ${marker} ESCAPE '\\\\'` +
        ` OR lower(${col('LastName')}) LIKE ${marker} ESCAPE '\\\\')`
      )
    })
  return clauses.length ? clauses.join(' AND ') : null
}

// FROM/WHERE for one district-scoped population. The state and district NAME
// are bound; only the district COLUMN is interpolated, because it is an
// identifier. `DatabricksVoterService.resolveDistrict` validates that column
// against the voter table's real column set before it ever reaches here.
export const buildScopeSql = (bag: Bag, args: DbxScopeArgs): string => {
  const { district, filters, search, idOverrides } = args
  const parts: string[] = [`${col('State')} = ${bag.bind(district.state)}`]

  // A State district whose name is the state has no membership rows at all,
  // which is why resolveDistrict special-cases it; scoping on State alone is
  // the same population.
  if (!district.useVoterOnlyPath) {
    parts.push(
      `${col(district.districtType)} = ${bag.bind(district.districtName)}`,
    )
  }

  if (search) {
    const searchSql = buildSearchSql(bag, search, district)
    if (searchSql) parts.push(searchSql)
  }

  const filterSql = buildVoterFiltersSql(
    bag,
    filters,
    idOverrides,
    args.contactsMadeIdOverrides,
    affinityColumnForDataset(args),
    district.dataset.overlayOrgSlug !== undefined,
    district.state,
  )
  if (filterSql) parts.push(filterSql)

  return `WHERE ${parts.join(' AND ')}`
}

export const buildAggregatesSql = (args: DbxScopeArgs): DbxStatement => {
  const bag = createBag()
  const sql =
    `SELECT COUNT(*) AS count,` +
    ` AVG(${col('Age_Int')}) AS avgAge,` +
    ` AVG(${col('Estimated_Income_Amount_Int')}) AS avgIncome` +
    ` FROM ${args.district.table} v ${buildScopeSql(bag, args)}`
  return { sql, params: bag.params }
}

// Everything GET /v1/contacts/list-detail needs, from one scan: the same
// demographics buildAggregatesSql returns, plus one conditional count per
// reachability channel. Each channel used to be its own statement with the
// channel's filter key AND'd into the scope, and the five-way fan-out was
// itself the cost — five statements per request put a median of nine in
// flight on a four-cluster serverless warehouse, past the point where it
// provisions new compute and bills a flat 3-5s for the provisioning.
//
// No household de-duplication here, because the aggregates path has never
// had any: COUNT(*) counts voters, and the conditional counts have to count
// the same population the base count does.
//
// With `countNewContacts` (a Win campaign with imported contacts) the trailing
// new_* columns count, of the same people, those only an import added.
export const buildListDetailAggregatesSql = (
  args: DbxScopeArgs & { countNewContacts?: boolean },
): DbxStatement => {
  const bag = createBag()
  const hasOverlay = args.district.dataset.overlayOrgSlug !== undefined
  const channels: Array<[string, string]> = [
    ['sms', isPresentSql('VoterTelephones_CellPhoneFormatted')],
    ['robocall', isPresentSql('VoterTelephones_LandlineFormatted')],
    ['phoneBanking', anyPhonePresentSql()],
    ['doorKnocking', addressPresentSql()],
    ['email', emailPresentSql(hasOverlay)],
  ]
  const newContactCounts =
    hasOverlay && args.countNewContacts === true
      ? [
          `COUNT_IF(${newContactSql()}) AS new_count`,
          ...channels.map(
            ([name, predicate]) =>
              `COUNT_IF(${predicate} AND ${newContactSql()}) AS new_${name}`,
          ),
        ]
      : []
  const sql =
    `SELECT COUNT(*) AS count,` +
    ` AVG(${col('Age_Int')}) AS avgAge,` +
    ` AVG(${col('Estimated_Income_Amount_Int')}) AS avgIncome,` +
    ` ${[
      ...channels.map(
        ([name, predicate]) => `COUNT_IF(${predicate}) AS ${name}`,
      ),
      ...newContactCounts,
    ].join(', ')}` +
    ` FROM ${args.district.table} v ${buildScopeSql(bag, args)}`
  return { sql, params: bag.params }
}

// With `countNewContacts` (ungrouped, over the overlay) a second column
// counts, of the same people, those only an import added.
export const buildCountSql = (
  args: DbxScopeArgs & {
    groupByHousehold?: boolean
    countNewContacts?: boolean
    distinctLandline?: boolean
    distinctGeoTargetableCellPhone?: boolean
    excludeCellPhoneKeys?: string[]
  },
): DbxStatement => {
  const bag = createBag()
  // COUNT(DISTINCT key) so totalResults counts households rather than voters,
  // matching the deduped page below.
  const countExpr = args.distinctLandline
    ? `COUNT(DISTINCT ${normalizedLandline()})`
    : args.distinctGeoTargetableCellPhone
      ? `COUNT(DISTINCT ${geoTargetableCellPhone(args.excludeCellPhoneKeys)})`
      : args.groupByHousehold
        ? `COUNT(DISTINCT ${householdKey()})`
        : 'COUNT(*)'
  const newCount =
    args.countNewContacts === true &&
    !args.groupByHousehold &&
    !args.distinctLandline &&
    !args.distinctGeoTargetableCellPhone &&
    args.district.dataset.overlayOrgSlug !== undefined
      ? `, COUNT_IF(${newContactSql()}) AS new_count`
      : ''
  const sql =
    `SELECT ${countExpr} AS voter_count${newCount} FROM ${args.district.table} v` +
    ` ${buildScopeSql(bag, args)}`
  return { sql, params: bag.params }
}

export type DbxFilterSet = Omit<DbxScopeArgs, 'district'>

// Many filter sets counted in one scan of the district: the shared `filters`
// narrow the scan once, and each set is one COUNT_IF over what it would add
// to buildCountSql's WHERE, built by the same builders. A set's count is
// the COUNT(*) buildCountSql gives it alone, as long as the shared filters
// are ones every set already carries.
export const buildFilterSetCountsSql = (
  args: Pick<DbxScopeArgs, 'district' | 'filters'> & {
    sets: DbxFilterSet[]
  },
): DbxStatement => {
  const bag = createBag()
  const { district } = args
  const scope = buildScopeSql(bag, { district, filters: args.filters })
  const counts = args.sets.map((set, i) => {
    const predicate = [
      set.search ? buildSearchSql(bag, set.search, district) : null,
      buildVoterFiltersSql(
        bag,
        set.filters,
        set.idOverrides,
        set.contactsMadeIdOverrides,
        affinityColumnForDataset({
          district,
          affinityColumn: set.affinityColumn,
        }),
        district.dataset.overlayOrgSlug !== undefined,
        district.state,
      ),
    ].filter((clause): clause is string => !!clause)
    return `COUNT_IF(${predicate.length ? predicate.join(' AND ') : 'TRUE'}) AS count_${i}`
  })
  const sql =
    `SELECT ${counts.join(', ')}` + ` FROM ${district.table} v ${scope}`
  return { sql, params: bag.params }
}

export const buildOverlapCountSql = (
  args: DbxScopeArgs & { savedFilterSets: FilterData[] },
): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, args)
  // A saved set with no predicates matches every row in scope, so it becomes
  // bare TRUE rather than being dropped from the OR; zero saved sets is the
  // union of nothing, so it becomes FALSE.
  const savedClauses = args.savedFilterSets.map(
    (saved) =>
      buildVoterFiltersSql(
        bag,
        saved,
        undefined,
        undefined,
        affinityColumnForDataset(args),
        args.district.dataset.overlayOrgSlug !== undefined,
        args.district.state,
      ) ?? 'TRUE',
  )
  const savedSetsClause =
    savedClauses.length > 0 ? `(${savedClauses.join(' OR ')})` : 'FALSE'
  const sql =
    `SELECT COUNT(*) AS overlap_count FROM ${args.district.table} v` +
    ` ${scope} AND ${savedSetsClause}`
  return { sql, params: bag.params }
}

// One voter by id, still scoped to the district. The scope is not redundant:
// an id from one district must not resolve through another office's drawer, so
// the same predicate the list uses also gates the detail read.
export const PERSON_EARLY_ABSENTEE_VOTED_COLUMN = 'early_absentee_voted'

export const buildPersonSql = (
  args: DbxScopeArgs & { columns: readonly string[]; id: string },
): DbxStatement => {
  const bag = createBag()
  // Trailing the column list so the row's named columns keep their
  // positions: whether L2 reports this person voting early or absentee, for
  // the detail's "Already voted". Folded in here rather than asked
  // separately, which would add a warehouse round trip to every open.
  const projection = [
    ...args.columns.map((column) => projectColumn(args.district, column)),
    `(${col('id')} IN (${earlyAbsenteeVotedIdsSql(args.district.state)})) AS ${ident(PERSON_EARLY_ABSENTEE_VOTED_COLUMN)}`,
  ].join(', ')
  const scope = buildScopeSql(bag, args)
  // Lowercased for the same reason idList is: this column is a STRING and
  // compares byte-exact, where the Postgres path cast to `uuid` and folded
  // case. z.guid() accepts a mixed-case guid and passes it through, so
  // without this a bookmarked upper-case URL 404s a person who exists.
  const idMarker = bag.bind(args.id.toLowerCase())
  // With the overlay, the id goes inside both sides of the join too, so the
  // warehouse joins one person instead of the whole district.
  const table =
    args.district.dataset.overlayOrgSlug === undefined
      ? args.district.table
      : contactOverlayTable(args.district, idMarker)
  const sql =
    `SELECT ${projection} FROM ${table} v ${scope}` +
    ` AND ${col('id')} = ${idMarker}` +
    ` LIMIT 1`
  return { sql, params: bag.params }
}

// The picker's option list: every distinct (County, Precinct) in the district
// with its voter count, no filters applied. Deliberately unfiltered — the list
// is the vocabulary of the dimension, so it must not shrink as the user
// narrows other filters and strand a precinct they already picked.
//
// Ordered by voter count so a truncated response keeps the precincts that
// matter, then by name for a stable tie-break. The cap is a safety valve
// rather than a working limit: the largest ICP district in the country is
// Kings County CA at 579 precincts, and p75 is 13-15. Sized to match the
// filter payload cap (MAX_PRECINCT_FILTER_VALUES = 5,000) so the picker
// cannot offer more options than a saved filter will accept.
export const MAX_PRECINCT_OPTIONS = 5_000

export const buildPrecinctsSql = (args: {
  district: DbxDistrict
}): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: { filters: [], filterValues: {}, filterOperators: {} },
  })
  const sql =
    `SELECT ${col('County')} AS county, ${col('Precinct')} AS precinct,` +
    ` COUNT(*) AS voters` +
    ` FROM ${args.district.table} v ${scope}` +
    ` GROUP BY ${col('County')}, ${col('Precinct')}` +
    ` ORDER BY voters DESC, county ASC, precinct ASC` +
    ` LIMIT ${bag.bind(MAX_PRECINCT_OPTIONS + 1, 'INT')}`
  return { sql, params: bag.params }
}

// Every (County, Precinct) in the district with its landline voters, for the
// free robocall offer's precinct assignment. The landline test is the one
// the robocall audience counts by. Same cap as buildPrecinctsSql, so a
// clipped list is detectable the same way.
export const buildPrecinctLandlinesSql = (args: {
  district: DbxDistrict
}): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: { filters: [], filterValues: {}, filterOperators: {} },
  })
  const landline = isPresentSql('VoterTelephones_LandlineFormatted')
  const sql =
    `SELECT ${col('County')} AS county, ${col('Precinct')} AS precinct,` +
    ` COUNT_IF(${landline}) AS landlines` +
    ` FROM ${args.district.table} v ${scope}` +
    ` GROUP BY ${col('County')}, ${col('Precinct')}` +
    ` ORDER BY county ASC, precinct ASC` +
    ` LIMIT ${bag.bind(MAX_PRECINCT_OPTIONS + 1, 'INT')}`
  return { sql, params: bag.params }
}

// How many of the given people are filed in each (County, Precinct): counts
// per precinct, never a person. The civic panel's seats read it where the
// district has no tract data.
export const buildPrecinctMembersSql = (args: {
  district: DbxDistrict
  personIds: string[]
}): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: filtersSchema.parse({ id: { in: args.personIds } }),
  })
  const sql =
    `SELECT ${col('County')} AS county, ${col('Precinct')} AS precinct,` +
    ` COUNT(*) AS people` +
    ` FROM ${args.district.table} v ${scope}` +
    ` GROUP BY ${col('County')}, ${col('Precinct')}`
  return { sql, params: bag.params }
}

export const HOUSEHOLD_PAGE_COLUMNS = ['householdId', 'householdSize'] as const

export const buildPageSql = (
  args: DbxScopeArgs & {
    columns: readonly string[]
    take: number
    skip: number
    groupByHousehold?: boolean
    // Keyset paging: rows after this id, in id order. A reader draining a
    // whole audience pages this way so no page sorts and skips everything
    // before it, the way a deep OFFSET does.
    afterId?: string
  },
): DbxStatement => {
  const bag = createBag()
  const projection = args.columns
    .map((column) => projectColumn(args.district, column))
    .join(', ')
  const scope = buildScopeSql(bag, args)
  if (!args.groupByHousehold) {
    const after =
      args.afterId === undefined
        ? ''
        : ` AND ${col('id')} > ${bag.bind(args.afterId)}`
    const limit = ` LIMIT ${bag.bind(num(args.take), 'INT')}`
    const offset =
      args.afterId === undefined
        ? ` OFFSET ${bag.bind(num(args.skip), 'INT')}`
        : ''
    const sql =
      `SELECT ${projection} FROM ${args.district.table} v ${scope}${after}` +
      ` ORDER BY ${col('id')}${limit}${offset}`
    return { sql, params: bag.params }
  }
  // Spark has no DISTINCT ON, so one representative per household comes from
  // ROW_NUMBER instead. Both windows are evaluated after the WHERE clause and
  // before the dedupe, so householdSize counts the voters at that address who
  // MATCH the active filters -- how many contacts the canvasser will actually
  // find there, not raw occupancy. id breaks the tie so paging is stable.
  const key = householdKey()
  const inner =
    `SELECT ${projection},` +
    ` ${key} AS ${ident('householdId')},` +
    ` COUNT(*) OVER (PARTITION BY ${key}) AS ${ident('householdSize')},` +
    ` ROW_NUMBER() OVER (PARTITION BY ${key}` +
    ` ORDER BY ${col('id')}) AS rn` +
    ` FROM ${args.district.table} v ${scope}`
  const sql =
    `SELECT * EXCEPT (rn) FROM (${inner}) WHERE rn = 1` +
    ` ORDER BY ${ident('householdId')}, ${ident('id')}` +
    ` LIMIT ${bag.bind(num(args.take), 'INT')}` +
    ` OFFSET ${bag.bind(num(args.skip), 'INT')}`
  return { sql, params: bag.params }
}

// A weighted draw's u: the seeded hash's low 32 bits over 2^32, offset
// half a step so it is never 0 or 1.
const HASH_UNIT_RANGE = '4294967296'

// CSV export projection. Every column is cast to string and null-coalesced
// because the Statement Execution API renders a SQL NULL as the literal text
// `null` in CSV, where Postgres COPY writes an empty field — without this the
// download would be full of the word "null".
// Sampling keeps Postgres's hash pre-cut, for a different reason. There it
// existed to keep the planner off a sequential scan; here it exists to avoid a
// sort. Ordering the whole population by a seeded hash measured 3-6s because
// it sorts every matching row, so the population is first cut to a 1/divisor
// slice and only the slice is ordered. The ORDER BY is what makes the draw
// random: without it LIMIT returns whichever slice rows Spark scans first,
// which follows file layout, and a small pool (divisor 1) has no slice at all.
// The id breaks a hash tie so the same seed returns the same rows.
export const buildSampleSql = (
  args: DbxScopeArgs & {
    columns: readonly string[]
    size: number
    seed: number
    hashDivisor: number
    hasCellPhone?: boolean
    excludeIds?: readonly string[]
    // Each row's draw weight, as SQL. Without it every row weighs the same.
    weight?: (bag: Bag) => string
  },
): DbxStatement => {
  const bag = createBag()
  const projection = args.columns
    .map((column) => projectColumn(args.district, column))
    .join(', ')
  const parts = [buildScopeSql(bag, args)]

  const cell = col('VoterTelephones_CellPhoneFormatted')
  if (args.hasCellPhone === true) parts.push(`AND ${cell} IS NOT NULL`)
  if (args.hasCellPhone === false) parts.push(`AND ${cell} IS NULL`)

  const excludeIds = args.excludeIds ?? []
  if (excludeIds.length > 0) {
    parts.push(`AND ${col('id')} NOT IN (${idList(excludeIds)})`)
  }

  const seed = bag.bind(num(args.seed), 'INT')
  const seededHash = `xxhash64(${col('id')}, ${seed})`
  const divisor = Math.max(1, Math.trunc(num(args.hashDivisor)))
  if (divisor > 1) {
    parts.push(`AND pmod(${seededHash}, ${bag.bind(divisor, 'INT')}) = 0`)
  }

  // Weighted, the slice is ordered by -ln(u) / w, u the same hash mapped
  // into (0, 1): the smallest n keys are a weighted draw without
  // replacement (Efraimidis and Spirakis), and equal weights order exactly
  // as the hash does.
  const order = args.weight
    ? `-ln((pmod(${seededHash}, ${HASH_UNIT_RANGE}) + 0.5)` +
      ` / ${HASH_UNIT_RANGE}) / (${args.weight(bag)})`
    : seededHash
  const sql =
    `SELECT ${projection} FROM ${args.district.table} v ${parts.join(' ')}` +
    ` ORDER BY ${order}, ${col('id')}` +
    ` LIMIT ${bag.bind(num(args.size), 'INT')}`
  return { sql, params: bag.params }
}

export const buildCsvSql = (
  args: DbxScopeArgs & { excludeColumns?: ExcludableVoterColumn[] },
): DbxStatement => {
  const bag = createBag()
  const excluded = new Set<string>(args.excludeColumns ?? [])
  const overlayColumns =
    args.district.dataset.overlayOrgSlug === undefined
      ? []
      : CONTACT_OVERLAY_DOWNLOAD_COLUMNS
  const projection = [...DOWNLOAD_COLUMNS, ...overlayColumns]
    .filter(({ column }) => !excluded.has(column))
    .map(
      ({ column, header }) =>
        `nvl(CAST(${col(column)} AS STRING), '') AS ${ident(header)}`,
    )
    .join(', ')
  const sql = `SELECT ${projection} FROM ${args.district.table} v ${buildScopeSql(bag, args)}`
  return { sql, params: bag.params }
}

// Unit-granularity twin of householdKey(), in Spark dialect. Every component
// is cast to STRING before COALESCE, because Spark will not COALESCE a
// non-string column with ''. The Postgres builder casts the same way, so a
// legacy key composed here is byte-identical to one composed there.
const unitKey = (columns: readonly string[]): string =>
  `concat_ws('|', ${columns
    .map((name) => `upper(trim(coalesce(cast(${col(name)} AS STRING), '')))`)
    .join(', ')})`

export const currentUnitKey = (): string =>
  unitKey(DOOR_KNOCKING_UNIT_KEY_COLUMNS)
const legacyUnitKey = (): string =>
  unitKey(DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS)

// Rooftop-geocoded rows only, the same v1 quality gate both Postgres door
// knocking queries apply.
const ROOFTOP_ONLY = `${col('Residence_Addresses_LatLongAccuracy')} = 'GeoMatchRooftop'`

// Lat/long are STRING in the mart, as they are TEXT in Postgres. No regex
// guard is needed here: Spark's cast yields NULL for a non-numeric value
// rather than aborting the statement, and NULL BETWEEN is not true, so a
// garbage coordinate falls out of the bbox exactly as it does in Postgres.
const latDouble = `CAST(${col('Residence_Addresses_Latitude')} AS DOUBLE)`
const lngDouble = `CAST(${col('Residence_Addresses_Longitude')} AS DOUBLE)`

// The door-knocking picker's saved-list count: one statement for many lists,
// counting DISTINCT households over the same rows the pack encodes
// (rooftop-accurate, with coordinates) so a normal list's number matches the
// map's own `runFilter` count. The resolve step that precedes this (saved
// filters, frozen samples, activity and server-side criteria) is the same one
// `list-detail` runs — what changes here is only the final aggregation: a
// distinct physical household rather than a person.
export const buildFilterSetHouseholdCountsSql = (
  args: Pick<DbxScopeArgs, 'district' | 'filters'> & {
    sets: DbxFilterSet[]
  },
): DbxStatement => {
  const bag = createBag()
  const { district } = args
  const scope = buildScopeSql(bag, { district, filters: args.filters })
  const counts = args.sets.map((set, i) => {
    const predicate = [
      set.search ? buildSearchSql(bag, set.search, district) : null,
      buildVoterFiltersSql(
        bag,
        set.filters,
        set.idOverrides,
        set.contactsMadeIdOverrides,
        affinityColumnForDataset({
          district,
          affinityColumn: set.affinityColumn,
        }),
        district.dataset.overlayOrgSlug !== undefined,
        district.state,
      ),
    ].filter((clause): clause is string => !!clause)
    const match = predicate.length ? predicate.join(' AND ') : 'TRUE'
    return (
      `COUNT(DISTINCT CASE WHEN ${match}` +
      ` THEN ${householdKey()} END) AS count_${i}`
    )
  })
  const sql =
    `SELECT ${counts.join(', ')}` +
    ` FROM ${district.table} v ${scope}` +
    ` AND ${ROOFTOP_ONLY}` +
    ` AND ${latDouble} IS NOT NULL AND ${lngDouble} IS NOT NULL`
  return { sql, params: bag.params }
}

export const buildDoorKnockingEvaluateSql = (
  args: DbxScopeArgs & {
    bbox: Bbox
    maxPeople: number
    excludePersonIds?: readonly string[]
    // Door knocking needs rooftop accuracy because it routes a human to a
    // door; a street-segment interpolation is not a place you can knock.
    // A count of who lives inside a drawn area needs no such thing, and
    // applying it there counts a different population than the caller's own
    // map drew — the contacts map has no accuracy gate at all, so every
    // interpolated dot on screen was silently uncountable. Defaults to the
    // door-knocking rule so that path is unchanged.
    requireRooftopAccuracy?: boolean
    // Only people living in this census tract (11-digit GEOID).
    tract?: string
  },
): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, args)
  const parts = [
    scope,
    ...(args.requireRooftopAccuracy === false ? [] : [`AND ${ROOFTOP_ONLY}`]),
    `AND ${latDouble} BETWEEN ${bag.bind(num(args.bbox.minLat))}` +
      ` AND ${bag.bind(num(args.bbox.maxLat))}`,
    `AND ${lngDouble} BETWEEN ${bag.bind(num(args.bbox.minLng))}` +
      ` AND ${bag.bind(num(args.bbox.maxLng))}`,
  ]

  const excluded = args.excludePersonIds ?? []
  if (excluded.length > 0) {
    parts.push(`AND ${col('id')} NOT IN (${idList(excluded)})`)
  }
  if (args.tract !== undefined) {
    parts.push(`AND ${tractSql()} = ${bag.bind(args.tract)}`)
  }

  const sql =
    `SELECT ${col('id')} AS ${ident('id')},` +
    ` ${col('FirstName')} AS ${ident('firstName')},` +
    ` ${col('LastName')} AS ${ident('lastName')},` +
    ` ${latDouble} AS ${ident('lat')},` +
    ` ${lngDouble} AS ${ident('lng')},` +
    ` ${currentUnitKey()} AS ${ident('addressKey')},` +
    ` nvl(${col('Residence_Addresses_AddressLine')}, '') AS ${ident('displayAddress')}` +
    ` FROM ${args.district.table} v ${parts.join(' ')}` +
    // LIMIT cap + 1 so an overflowing polygon is detected without counting.
    // The caller rejects rather than truncating.
    ` LIMIT ${bag.bind(num(args.maxPeople) + 1, 'INT')}`
  return { sql, params: bag.params }
}

const METERS_PER_DEGREE_LAT = 110_540
const METERS_PER_DEGREE_LNG_AT_EQUATOR = 111_320

// About two blocks: small enough that a cell and its neighbors are a walk,
// big enough that a suburban street still fills one.
const WALKABLE_CELL_METERS = 200

// The densest walkable cluster of households, over every eligible household
// in scope rather than a capped first slice of rows: a LIMIT without an
// ORDER BY returns whichever rows Spark scans first, which follows file
// layout and can sit in one corner of a large district. Households (by unit
// key) go into ~200m cells on a grid scaled at their mean latitude; the cell
// whose 3x3 neighborhood holds the most households is the seed (ties to the
// lower `cx:cy` key, compared as text), and the households nearest the
// mean position of that neighborhood's households are taken, closest first
// and then by key, up to `households`. Only those doors leave the
// warehouse: a position and resident ids each, no name or address.
export const buildWalkableAreaSql = (
  args: DbxScopeArgs & {
    households: number
    excludePersonIds?: readonly string[]
    // Only people living in this census tract (11-digit GEOID).
    tract?: string
  },
): DbxStatement => {
  const bag = createBag()
  const parts = [
    buildScopeSql(bag, args),
    `AND ${ROOFTOP_ONLY}`,
    `AND ${latDouble} IS NOT NULL AND ${lngDouble} IS NOT NULL`,
  ]
  const excluded = args.excludePersonIds ?? []
  if (excluded.length > 0) {
    parts.push(`AND ${col('id')} NOT IN (${idList(excluded)})`)
  }
  if (args.tract !== undefined) {
    parts.push(`AND ${tractSql()} = ${bag.bind(args.tract)}`)
  }
  const cell = WALKABLE_CELL_METERS
  const sql =
    `WITH points AS (SELECT ${col('id')} AS id, ${latDouble} AS lat,` +
    ` ${lngDouble} AS lng, ${currentUnitKey()} AS addressKey` +
    ` FROM ${args.district.table} v ${parts.join(' ')}),` +
    ` homes AS (SELECT addressKey, min(lat) AS lat, min(lng) AS lng` +
    ` FROM points GROUP BY addressKey),` +
    ` grid AS (SELECT ${METERS_PER_DEGREE_LNG_AT_EQUATOR}` +
    ` * cos(radians(avg(lat))) AS lngScale FROM homes),` +
    ` placed AS (SELECT h.addressKey, h.lng * g.lngScale AS x,` +
    ` h.lat * ${METERS_PER_DEGREE_LAT} AS y FROM homes h CROSS JOIN grid g),` +
    ` cells AS (SELECT floor(x / ${cell}) AS cx, floor(y / ${cell}) AS cy,` +
    ` count(*) AS n, sum(x) AS sx, sum(y) AS sy FROM placed` +
    ` GROUP BY floor(x / ${cell}), floor(y / ${cell})),` +
    ` spread AS (SELECT c.cx + ox.d AS kx, c.cy + oy.d AS ky, c.n, c.sx,` +
    ` c.sy FROM cells c CROSS JOIN (VALUES (-1), (0), (1)) AS ox(d)` +
    ` CROSS JOIN (VALUES (-1), (0), (1)) AS oy(d)),` +
    ` scored AS (SELECT s.kx, s.ky, sum(s.n) AS score,` +
    ` sum(s.sx) / sum(s.n) AS centerX, sum(s.sy) / sum(s.n) AS centerY` +
    ` FROM spread s JOIN cells c ON c.cx = s.kx AND c.cy = s.ky` +
    ` GROUP BY s.kx, s.ky),` +
    ` seed AS (SELECT centerX, centerY FROM scored` +
    ` ORDER BY score DESC, concat(kx, ':', ky) LIMIT 1),` +
    ` picked AS (SELECT p.addressKey FROM placed p CROSS JOIN seed s` +
    ` ORDER BY hypot(p.x - s.centerX, p.y - s.centerY), p.addressKey` +
    ` LIMIT ${bag.bind(num(args.households), 'INT')})` +
    ` SELECT min(p.lat) AS ${ident('lat')}, min(p.lng) AS ${ident('lng')},` +
    ` concat_ws(',', array_sort(collect_list(p.id)))` +
    ` AS ${ident('personIds')}` +
    ` FROM points p JOIN picked k ON k.addressKey = p.addressKey` +
    ` GROUP BY p.addressKey ORDER BY ${ident('personIds')}`
  return { sql, params: bag.params }
}

// A route freezes all of its keys in one transaction, so a request carries
// either the current three-column key or the legacy seven-column one, never a
// mixture. The Postgres builder picks one expression for that reason and this
// one does the same: compiling both would put a second seven-column concat on
// every row of the scan for a branch that is never taken.
const residentsKeyMatch = (
  bag: Bag,
  addressKeys: readonly string[],
): { match: string; key: string } => {
  const legacyKeys = addressKeys.filter(isLegacyDoorKnockingUnitKey)
  const currentKeys = addressKeys.filter(
    (key) => !isLegacyDoorKnockingUnitKey(key),
  )
  const inList = (keys: readonly string[]): string =>
    keys.map((key) => bag.bind(key)).join(', ')

  if (legacyKeys.length === 0) {
    const key = currentUnitKey()
    return { match: `${key} IN (${inList(addressKeys)})`, key }
  }
  if (currentKeys.length === 0) {
    const key = legacyUnitKey()
    return { match: `${key} IN (${inList(legacyKeys)})`, key }
  }
  const current = currentUnitKey()
  const legacy = legacyUnitKey()
  return {
    match:
      `(${current} IN (${inList(currentKeys)})` +
      ` OR ${legacy} IN (${inList(legacyKeys)}))`,
    key:
      `CASE WHEN ${current} IN (${inList(currentKeys)})` +
      ` THEN ${current} ELSE ${legacy} END`,
  }
}

export const DOOR_KNOCKING_RESIDENT_COLUMNS = [
  'Age',
  'Age_Int',
  'Parties_Description',
  'Voter_Status',
  'Marital_Status',
  'Presence_Of_Children',
  'Veteran_Status',
  'Homeowner_Probability_Model',
  'Business_Owner',
  'Education_Of_Person',
  'Estimated_Income_Amount_Int',
  'Language_Code',
  'EthnicGroups_EthnicGroup1Desc',
] as const

export const buildDoorKnockingResidentsSql = (args: {
  district: DbxDistrict
  addressKeys: readonly string[]
  residentsCap: number
}): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: { filters: [], filterValues: {}, filterOperators: {} },
  })
  const { match, key } = residentsKeyMatch(bag, args.addressKeys)
  const projection = DOOR_KNOCKING_RESIDENT_COLUMNS.map(
    (column) => `${col(column)} AS ${ident(column)}`,
  ).join(', ')

  const sql =
    `SELECT ${col('id')} AS ${ident('id')},` +
    ` ${col('FirstName')} AS ${ident('firstName')},` +
    ` ${col('LastName')} AS ${ident('lastName')},` +
    ` ${col('VoterTelephones_CellPhoneFormatted')} AS ${ident('cellPhone')},` +
    ` ${col('VoterTelephones_LandlineFormatted')} AS ${ident('landline')},` +
    ` (${col('StateVoterID')} IS NOT NULL) AS ${ident('registered')},` +
    ` ${projection},` +
    ` ${key} AS ${ident('addressKey')}` +
    ` FROM ${args.district.table} v ${scope} AND ${ROOFTOP_ONLY} AND ${match}` +
    ` LIMIT ${bag.bind(num(args.residentsCap) + 1, 'INT')}`
  return { sql, params: bag.params }
}

// The pack's projection, in PackRow order. Read as CSV through external links
// rather than inline JSON: this drains a whole district (600k+ rows) and the
// inline path accumulates every chunk in memory before returning, which is the
// same unbounded materialization the Postgres cursor exists to avoid.
export const PACK_CSV_COLUMNS = [
  'id',
  'lat',
  'lng',
  'hhKey',
  'Parties_Description',
  'Age_Int',
  'Gender',
  'Voter_Status',
  'Marital_Status',
  'Veteran_Status',
  'Presence_Of_Children',
  'Homeowner_Probability_Model',
  'Business_Owner',
  'Education_Of_Person',
  'Estimated_Income_Amount_Int',
  'Language_Code',
  'EthnicGroups_EthnicGroup1Desc',
  // The precinct dim's two halves. A precinct number is unique only inside
  // its county, so the pair is the identity and the encoder joins them with
  // `encodePrecinctPair` — the same representation the saved filter stores.
  'County',
  'Precinct',
  'registered',
  'hasCellPhone',
  'hasLandline',
] as const

export const buildPackSql = (args: { district: DbxDistrict }): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: { filters: [], filterValues: {}, filterOperators: {} },
  })
  const passthrough = [
    'Parties_Description',
    'Age_Int',
    'Gender',
    'Voter_Status',
    'Marital_Status',
    'Veteran_Status',
    'Presence_Of_Children',
    'Homeowner_Probability_Model',
    'Business_Owner',
    'Education_Of_Person',
    'Estimated_Income_Amount_Int',
    'Language_Code',
    'EthnicGroups_EthnicGroup1Desc',
    'County',
    'Precinct',
  ]
    // Read back as CSV, where the Statement Execution API renders a SQL NULL
    // as the literal text `null`. Coalescing to '' here makes the empty case
    // unambiguous for the parser, the same reason buildCsvSql does it.
    .map(
      (column) => `nvl(CAST(${col(column)} AS STRING), '') AS ${ident(column)}`,
    )
    .join(', ')

  // No ORDER BY, deliberately: the pack carries no person identity on the wire
  // and the client walks it positionally, so nothing downstream can observe
  // row order. Sorting a district is not free.
  const sql =
    `SELECT ${col('id')} AS ${ident('id')},` +
    ` ${latDouble} AS ${ident('lat')},` +
    ` ${lngDouble} AS ${ident('lng')},` +
    ` ${householdKey()} AS ${ident('hhKey')},` +
    ` ${passthrough},` +
    ` (${col('StateVoterID')} IS NOT NULL) AS ${ident('registered')},` +
    ` (${col('VoterTelephones_CellPhoneFormatted')} IS NOT NULL)` +
    ` AS ${ident('hasCellPhone')},` +
    ` (${col('VoterTelephones_LandlineFormatted')} IS NOT NULL)` +
    ` AS ${ident('hasLandline')}` +
    ` FROM ${args.district.table} v ${scope}` +
    ` AND ${ROOFTOP_ONLY}` +
    ` AND ${latDouble} IS NOT NULL AND ${lngDouble} IS NOT NULL`
  return { sql, params: bag.params }
}

// The two door-knocking row shapes, declared beside the projections that
// produce them. VoterDoorKnockingService shapes both engines' rows through one
// code path, so these mirror the Postgres row types exactly.
export type DbxEvaluateRow = {
  id: string
  firstName: string | null
  lastName: string | null
  lat: number
  lng: number
  addressKey: string
  displayAddress: string
}

export type DbxWalkableHouseholdRow = {
  lat: number
  lng: number
  personIds: string[]
}

export type DbxResidentRow = {
  id: string
  firstName: string | null
  lastName: string | null
  Age: string | null
  Age_Int: number | null
  Parties_Description: string | null
  cellPhone: string | null
  landline: string | null
  addressKey: string
  registered: boolean
  Voter_Status: string | null
  Marital_Status: string | null
  Presence_Of_Children: string | null
  Veteran_Status: string | null
  Homeowner_Probability_Model: string | null
  Business_Owner: string | null
  Education_Of_Person: string | null
  Estimated_Income_Amount_Int: number | null
  Language_Code: string | null
  EthnicGroups_EthnicGroup1Desc: string | null
}
