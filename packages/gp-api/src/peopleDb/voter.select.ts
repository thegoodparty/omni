import { Prisma } from '@/generated/prisma'
import { Voter } from './voter.types'

const VOTER_SELECT_COLUMNS = [
  'id',
  'LALVOTERID',
  'State',
  'FirstName',
  'MiddleName',
  'LastName',
  'NameSuffix',
  'Residence_Addresses_AddressLine',
  'Residence_Addresses_ExtraAddressLine',
  'Residence_Addresses_City',
  'Residence_Addresses_State',
  'Residence_Addresses_Zip',
  'Residence_Addresses_ZipPlus4',
  'Mailing_Addresses_AddressLine',
  'Mailing_Addresses_ExtraAddressLine',
  'Mailing_Addresses_City',
  'Mailing_Addresses_State',
  'Mailing_Addresses_Zip',
  'Mailing_Addresses_ZipPlus4',
  'Residence_Addresses_Latitude',
  'Residence_Addresses_Longitude',
  'VoterTelephones_LandlineFormatted',
  'VoterTelephones_CellPhoneFormatted',
  'Email',
  'ContactIsNew',
  'ContactSource',
  'Registered_Voter',
  'Age',
  'Gender',
  'Parties_Description',
  'Business_Owner',
  'Education_Of_Person',
  'Estimated_Income_Amount_Int',
  'Homeowner_Probability_Model',
  'Language_Code',
  'Marital_Status',
  'Presence_Of_Children',
  'Veteran_Status',
  'Voter_Status',
  'Early_Vote_Status',
  'EthnicGroups_EthnicGroup1Desc',
  'Age_Int',
  'VotingPerformanceEvenYearGeneral',
  'VotingPerformanceMinorElection',
] as const satisfies (keyof Voter)[]

export type BaseSelectedField = (typeof VOTER_SELECT_COLUMNS)[number]

export type ExtraSelectedField = Exclude<keyof Voter, BaseSelectedField>

export function buildVoterSelectSql(
  extraFields: ExtraSelectedField[] = [],
  computedColumns: Prisma.Sql[] = [],
  distinctClause: Prisma.Sql = Prisma.empty,
) {
  const columnNames = Array.from(
    new Set([...VOTER_SELECT_COLUMNS, ...extraFields]),
  )
  const quoteIdent = (id: string) => `"${id.replace(/"/g, '""')}"`
  const cols: Prisma.Sql[] = columnNames.map((f) => {
    return Prisma.sql`${Prisma.raw(`v.${quoteIdent(f)} AS ${quoteIdent(f)}`)}`
  })
  cols.push(...computedColumns)

  return {
    columnNames,
    sql: Prisma.sql`SELECT ${distinctClause}${Prisma.join(cols, ', ')}`,
  }
}

export type BaseDbPerson = Pick<Voter, BaseSelectedField> & {
  householdId?: string | null
  householdSize?: bigint | number | null
}

// The curated CSV subset with friendly headers (ENG-10766), restored from the
// pre-ENG-5032 gp-api `headerMapping.const.ts` (deleted at eb198e327) and
// then widened past it (DATA-2281). `satisfies` (not a widening annotation)
// pins `column` to `keyof Voter` so a rename/typo fails to compile, while
// keeping each entry's literal column name available for
// `EXCLUDABLE_VOTER_COLUMNS` below; most excludable columns
// (turnout/vote-history) are download-only and never appear in
// `VOTER_SELECT_COLUMNS`. The leading run preserves the legacy mapping's
// order, and everything after `Primary_2020` is a DATA-2281 addition. Election
// history ships the four most recent General/Primary years instead of the
// legacy's hardcoded 2016-2022. Two legacy keys remain unrepresented:
// `Mailing_Families_HHCount` and `Mailing_HHParties_Description` have no
// mailing-household equivalent in today's L2 uniform (only the residence-side
// `Residence_Families_HHVotersCount`, which the serving table does not carry,
// and `Residence_HHParties_Description`, which ships above).
export const DOWNLOAD_COLUMNS = [
  { column: 'LALVOTERID', header: 'Voter ID' },
  { column: 'FirstName', header: 'First Name' },
  { column: 'MiddleName', header: 'Middle Name' },
  { column: 'LastName', header: 'Last Name' },
  { column: 'NameSuffix', header: 'Suffix' },
  { column: 'Parties_Description', header: 'Registered Party' },
  { column: 'Gender', header: 'Gender' },
  { column: 'Age', header: 'Age' },
  { column: 'VotingPerformanceEvenYearGeneral', header: 'Likelihood to vote' },
  {
    column: 'VotingPerformanceEvenYearPrimary',
    header: 'Primary Likelihood to Vote',
  },
  {
    column: 'VotingPerformanceEvenYearGeneralAndPrimary',
    header: 'Combined General and Primary Likelihood to Vote',
  },
  { column: 'Residence_Addresses_ApartmentType', header: 'Apartment Type' },
  { column: 'EthnicGroups_EthnicGroup1Desc', header: 'Ethnicity' },
  { column: 'Residence_Addresses_Latitude', header: 'Latitude' },
  { column: 'Residence_Addresses_Longitude', header: 'Longitude' },
  {
    column: 'Residence_HHParties_Description',
    header: 'Household Party Registration',
  },
  { column: 'SequenceOddEven', header: 'Street Number Odd/Even' },
  { column: 'VoterTelephones_CellPhoneFormatted', header: 'Cell Phone' },
  {
    column: 'VoterTelephones_CellConfidenceCode',
    header: 'Cell Phone Confidence Code',
  },
  { column: 'VoterTelephones_LandlineFormatted', header: 'Landline' },
  {
    column: 'VoterTelephones_LandlineConfidenceCode',
    header: 'Landline Confidence Code',
  },
  {
    column: 'VoterParties_Change_Changed_Party',
    header: 'Voter Changed Party?',
  },
  { column: 'Residence_Addresses_AddressLine', header: 'Address' },
  {
    column: 'Residence_Addresses_ExtraAddressLine',
    header: 'Second Address Line',
  },
  { column: 'Residence_Addresses_HouseNumber', header: 'House Number' },
  { column: 'Residence_Addresses_City', header: 'City' },
  { column: 'Residence_Addresses_State', header: 'State' },
  { column: 'Residence_Addresses_Zip', header: 'Zipcode' },
  { column: 'Residence_Addresses_ZipPlus4', header: 'Zip+4' },
  { column: 'Mailing_Addresses_AddressLine', header: 'Mailing Address' },
  {
    column: 'Mailing_Addresses_ExtraAddressLine',
    header: 'Mailing Address Extra Line',
  },
  { column: 'Mailing_Addresses_City', header: 'Mailing City' },
  { column: 'Mailing_Addresses_State', header: 'Mailing State' },
  { column: 'Mailing_Addresses_Zip', header: 'Mailing Zip' },
  { column: 'Mailing_Addresses_ZipPlus4', header: 'Mailing Zip+4' },
  { column: 'Mailing_Addresses_DPBC', header: 'Mailing Bar Code' },
  { column: 'Mailing_Addresses_CheckDigit', header: 'Mailing Verifier' },
  { column: 'Mailing_Addresses_HouseNumber', header: 'Mailing House Number' },
  {
    column: 'Mailing_Addresses_PrefixDirection',
    header: 'Mailing Address Prefix',
  },
  { column: 'Mailing_Addresses_StreetName', header: 'Mailing Street Name' },
  { column: 'Mailing_Addresses_Designator', header: 'Mailing Designator' },
  {
    column: 'Mailing_Addresses_SuffixDirection',
    header: 'Mailing Suffix Direction',
  },
  {
    column: 'Mailing_Addresses_ApartmentNum',
    header: 'Mailing Apartment Number',
  },
  {
    column: 'Mailing_Addresses_ApartmentType',
    header: 'Mailing Apartment Type',
  },
  { column: 'Marital_Status', header: 'Marital Status' },
  { column: 'Mailing_Families_FamilyID', header: 'Mailing Family ID' },
  { column: 'General_2026', header: 'Voted in 2026' },
  { column: 'General_2024', header: 'Voted in 2024' },
  { column: 'General_2022', header: 'Voted in 2022' },
  { column: 'General_2020', header: 'Voted in 2020' },
  { column: 'Primary_2026', header: 'Voted in 2026 Primary' },
  { column: 'Primary_2024', header: 'Voted in 2024 Primary' },
  { column: 'Primary_2022', header: 'Voted in 2022 Primary' },
  { column: 'Primary_2020', header: 'Voted in 2020 Primary' },
  // DATA-2281: fields already carried by the serving Voter table that the
  // curated subset never projected. Appended rather than interleaved so no
  // existing column changes position for anyone whose spreadsheet or import
  // mapping is keyed on column order.
  { column: 'Business_Owner', header: 'Business Owner' },
  { column: 'Education_Of_Person', header: 'Education Level' },
  { column: 'Estimated_Income_Amount', header: 'Estimated Household Income' },
  { column: 'Homeowner_Probability_Model', header: 'Homeowner Likelihood' },
  { column: 'Presence_Of_Children', header: 'Children in Household' },
  { column: 'PlaceOfBirth', header: 'Place of Birth' },
  // Two headers the legacy mapping had and ENG-10766 could not map. Despite
  // its name `Language_Code` holds language names, not codes ("English",
  // "Spanish"), so it does serve the legacy `Languages_Description`;
  // `Veteran_Status` stands in for `MilitaryStatus_Description`.
  { column: 'Language_Code', header: 'Spoken Language' },
  { column: 'Veteran_Status', header: 'Military Active/Veteran' },
  { column: 'StateVoterID', header: 'State Voter ID' },
  { column: 'CalculatedRegDate', header: 'Registration Date' },
  { column: 'Active', header: 'Registration Active (A/I)' },
  { column: 'AbsenteeTypes_Description', header: 'Absentee Type' },
  {
    column: 'VotingPerformanceMinorElection',
    header: 'Local Election Likelihood to Vote',
  },
  { column: 'Residence_Addresses_StreetName', header: 'Street Name' },
  { column: 'Residence_Addresses_Designator', header: 'Street Designator' },
  { column: 'Residence_Addresses_ApartmentNum', header: 'Apartment Number' },
  { column: 'SequenceZigZag', header: 'Street Number Zig Zag' },
  // Odd-year local turnout and presidential primaries, which the even-year
  // General/Primary series above misses entirely. Municipal candidates are the
  // ones who need the odd years.
  { column: 'AnyElection_2025', header: 'Voted in 2025 Local Election' },
  { column: 'AnyElection_2023', header: 'Voted in 2023 Local Election' },
  { column: 'AnyElection_2021', header: 'Voted in 2021 Local Election' },
  {
    column: 'PresidentialPrimary_2024',
    header: 'Voted in 2024 Presidential Primary',
  },
  {
    column: 'PresidentialPrimary_2020',
    header: 'Voted in 2020 Presidential Primary',
  },
  { column: 'Early_Vote_Status', header: 'Early Vote Likelihood' },
] as const satisfies ReadonlyArray<{ column: keyof Voter; header: string }>

export type DownloadColumn = (typeof DOWNLOAD_COLUMNS)[number]['column']

// Appended to the export only when the read joins the org's imported
// contacts, so a download without them keeps its columns.
export const CONTACT_OVERLAY_DOWNLOAD_COLUMNS = [
  { column: 'Email', header: 'Email' },
  { column: 'ContactIsNew', header: 'New Contact' },
] as const satisfies ReadonlyArray<{ column: keyof Voter; header: string }>

// Columns a caller may ask the download COPY to omit from its projection
// (ENG-10696: the Serve party-visibility rule; ENG-10830: extended to the
// remaining party fields, turnout propensity, and vote history; #1933's
// partial revert added ethnicity; then the L2 voter id). `satisfies` pins
// this to an actual `DOWNLOAD_COLUMNS` column so a typo can't silently
// become a no-op filter. This is also the Serve download's exclusion set:
// `ContactsService` passes it verbatim, so every party, turnout-propensity,
// vote-history or ethnicity column added to `DOWNLOAD_COLUMNS` must be
// listed here too.
export const EXCLUDABLE_VOTER_COLUMNS = [
  // The L2 vendor id is our own join key, not a fact about the constituent.
  // A Serve list goes out to be worked — printed, mailed, handed to a
  // volunteer — and the id rides along on every copy while meaning nothing
  // to anyone holding it. Scoped to Serve: Win's download is a voter-file
  // extract, and keeps it.
  'LALVOTERID',
  // A Serve list may not be cut by ethnicity, so it may not carry the column
  // out either — a per-person value in the CSV is the same individual-level
  // attachment the filter gate refuses, reached by export instead of by
  // filter. Win keeps it; this set is only ever applied to an `eo-` download.
  'EthnicGroups_EthnicGroup1Desc',
  'Parties_Description',
  'Residence_HHParties_Description',
  'VoterParties_Change_Changed_Party',
  'VotingPerformanceEvenYearGeneral',
  'Early_Vote_Status',
  'VotingPerformanceEvenYearPrimary',
  'VotingPerformanceEvenYearGeneralAndPrimary',
  'General_2026',
  'General_2024',
  'General_2022',
  'General_2020',
  'Primary_2026',
  'Primary_2024',
  'Primary_2022',
  'Primary_2020',
  'VotingPerformanceMinorElection',
  'AnyElection_2025',
  'AnyElection_2023',
  'AnyElection_2021',
  'PresidentialPrimary_2024',
  'PresidentialPrimary_2020',
] as const satisfies readonly DownloadColumn[]

export type ExcludableVoterColumn = (typeof EXCLUDABLE_VOTER_COLUMNS)[number]
