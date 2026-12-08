const FEMALE_FIRST_NAMES = [
  'Mary',
  'Patricia',
  'Jennifer',
  'Linda',
  'Elizabeth',
  'Barbara',
  'Susan',
  'Jessica',
  'Sarah',
  'Karen',
  'Lisa',
  'Nancy',
  'Betty',
  'Sandra',
  'Margaret',
  'Ashley',
  'Kimberly',
  'Emily',
  'Donna',
  'Michelle',
  'Carol',
  'Amanda',
  'Melissa',
  'Deborah',
  'Stephanie',
  'Rebecca',
  'Laura',
  'Helen',
  'Sharon',
  'Cynthia',
  'Kathleen',
  'Amy',
  'Angela',
  'Anna',
  'Brenda',
  'Emma',
  'Olivia',
  'Hannah',
  'Grace',
  'Rachel',
]

const MALE_FIRST_NAMES = [
  'James',
  'Robert',
  'John',
  'Michael',
  'David',
  'William',
  'Richard',
  'Joseph',
  'Thomas',
  'Charles',
  'Christopher',
  'Daniel',
  'Matthew',
  'Anthony',
  'Mark',
  'Donald',
  'Steven',
  'Paul',
  'Andrew',
  'Joshua',
  'Kenneth',
  'Kevin',
  'Brian',
  'George',
  'Timothy',
  'Ronald',
  'Edward',
  'Jason',
  'Jeffrey',
  'Ryan',
  'Jacob',
  'Gary',
  'Nicholas',
  'Eric',
  'Jonathan',
  'Stephen',
  'Larry',
  'Justin',
  'Scott',
  'Benjamin',
]

const OTHER_FIRST_NAMES = [
  'Alex',
  'Jordan',
  'Taylor',
  'Casey',
  'Morgan',
  'Riley',
  'Jamie',
  'Avery',
  'Quinn',
  'Cameron',
]

const LAST_NAMES = [
  'Smith',
  'Johnson',
  'Williams',
  'Brown',
  'Jones',
  'Garcia',
  'Miller',
  'Davis',
  'Rodriguez',
  'Martinez',
  'Hernandez',
  'Lopez',
  'Gonzalez',
  'Wilson',
  'Anderson',
  'Thomas',
  'Taylor',
  'Moore',
  'Jackson',
  'Martin',
  'Lee',
  'Perez',
  'Thompson',
  'White',
  'Harris',
  'Sanchez',
  'Clark',
  'Ramirez',
  'Lewis',
  'Robinson',
  'Walker',
  'Young',
  'Allen',
  'King',
  'Wright',
  'Scott',
  'Torres',
  'Nguyen',
  'Hill',
  'Flores',
  'Green',
  'Adams',
  'Nelson',
  'Baker',
  'Hall',
  'Rivera',
  'Campbell',
  'Mitchell',
  'Carter',
  'Roberts',
  'Gomez',
  'Phillips',
  'Evans',
  'Turner',
  'Diaz',
  'Parker',
  'Cruz',
  'Edwards',
  'Collins',
  'Reyes',
]

const STREETS = [
  'Maple St',
  'Oak Ave',
  'Pine St',
  'Cedar Ln',
  'Elm St',
  'Birch Rd',
  'Willow Dr',
  'Aspen Ct',
  'Spruce Way',
  'Juniper Ave',
  'Meadow Ln',
  'Ridge Rd',
  'Prairie Dr',
  'Sunset Blvd',
  'Hillcrest Ave',
  'Lakeview Dr',
  'Park Pl',
  'River Rd',
  'Valley View Ln',
  'Orchard St',
  'Highland Ave',
  'Garden Ct',
  'Forest Dr',
  'Meadowlark Ln',
  'Harvest Way',
  'Canyon Rd',
  'Brookside Dr',
  'Fairview Ave',
  'Golden Ln',
  'Summit St',
]

const quote = (name: string): string => `\`${name}\``

// Every list is ours and plain ASCII, so it can be inlined without escaping.
const literalArray = (values: readonly string[]): string =>
  `array(${values.map((value) => `'${value}'`).join(', ')})`

// Deterministic in the value alone: the salt separates columns, so the same
// real value always gets the same stand-in, in every read and every call.
const pick = (values: readonly string[], salt: string, column: string) =>
  `element_at(${literalArray(values)}, ` +
  `CAST(pmod(xxhash64('${salt}', ${column}), ${values.length}) AS INT) + 1)`

const keepBlank = (column: string, fake: string): string =>
  `CASE WHEN ${column} IS NULL OR trim(${column}) = '' THEN ${column} ` +
  `ELSE ${fake} END`

const firstName = (column: string, gender: string): string =>
  keepBlank(
    column,
    `CASE ${gender} WHEN 'F' THEN ${pick(FEMALE_FIRST_NAMES, 'first', column)}` +
      ` WHEN 'M' THEN ${pick(MALE_FIRST_NAMES, 'first', column)}` +
      ` ELSE ${pick(OTHER_FIRST_NAMES, 'first', column)} END`,
  )

const addressLine = (column: string): string =>
  keepBlank(
    column,
    `concat(CAST(100 + pmod(xxhash64('house', ${column}), 9900) AS STRING),` +
      ` ' ', ${pick(STREETS, 'street', column)})`,
  )

// 555-0100 through 555-0199 is the range reserved for fiction. The area code
// is kept so the number still reads as local.
const phone = (column: string): string =>
  keepBlank(
    column,
    `concat(CASE WHEN ${column} RLIKE '^[(][0-9]{3}[)] '` +
      ` THEN substring(${column}, 1, 6) ELSE '(555) ' END,` +
      ` '555-01', lpad(CAST(pmod(xxhash64('phone', ${column}), 100)` +
      " AS STRING), 2, '0'))",
  )

export const FAKED_IDENTITY_COLUMNS = [
  'FirstName',
  'LastName',
  'Residence_Addresses_AddressLine',
  'VoterTelephones_CellPhoneFormatted',
  'VoterTelephones_LandlineFormatted',
] as const

type FakedColumn = (typeof FAKED_IDENTITY_COLUMNS)[number]

const isFaked = (column: string): column is FakedColumn =>
  FAKED_IDENTITY_COLUMNS.some((faked) => faked === column)

const fakeFor = (column: FakedColumn, relation: string): string => {
  const ref = (name: string) => `${relation}.${quote(name)}`
  switch (column) {
    case 'FirstName':
      return firstName(ref(column), ref('Gender'))
    case 'LastName':
      return keepBlank(ref(column), pick(LAST_NAMES, 'last', ref(column)))
    case 'Residence_Addresses_AddressLine':
      return addressLine(ref(column))
    case 'VoterTelephones_CellPhoneFormatted':
    case 'VoterTelephones_LandlineFormatted':
      return phone(ref(column))
  }
}

// The projection a test-owned organization's agent reads: identifying
// columns are swapped for stand-ins before the model's SELECT can see them,
// so its WHERE, GROUP BY and ORDER BY only ever touch the stand-ins.
export const projectPeopleColumn = (
  column: string,
  relation: string,
  fakeIdentities: boolean,
): string =>
  fakeIdentities && isFaked(column)
    ? `${fakeFor(column, relation)} AS ${quote(column)}`
    : quote(column)
