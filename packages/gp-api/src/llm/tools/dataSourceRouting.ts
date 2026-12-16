import type { PeopleDataset } from '@/peopleDb/services/peopleDataset.service'

export const dataSourceRoutingRules = (
  peopleDataset: PeopleDataset,
): string => {
  const rules = [
    '  - Use describe_filter_dimensions and count_contacts for contact counts, saved lists and outreach activity. They do not return person records.',
    '  - If available, use describe_people_data and query_people_data for the authorized district records and fields that describe tool lists, not for uploaded-contact or outreach history. Use get_district_issue_signals for district-wide modeled estimates, never individual opinions.',
    ...(peopleDataset.base === 'constituents'
      ? [
          '  - The district data includes adult residents whether or not they are registered to vote. A modeled estimate is not an opinion poll of all residents.',
        ]
      : []),
    // The import overlay and the resident layer are separate, so what a read
    // includes is `overlayUploads`/`residentLayer`, never the join's presence.
    ...(peopleDataset.overlayOrgSlug === undefined
      ? []
      : [
          ...(peopleDataset.overlayUploads === true
            ? peopleDataset.overlayOrgSlug.startsWith('eo-')
              ? [
                  '  - Contact counts, saved lists and district records include this office’s imported contacts. Use get_uploaded_contact_counts, when available, for counts of uploaded contacts and uploaded email addresses.',
                ]
              : [
                  '  - Contact counts and saved lists include new contacts added unless filtered. count_contacts gives newContactsCount separately; subtract it from count for the voter count. The source dimension can select only one group.',
                  '  - query_people_data rows and counts over these records also include new contacts added, and it has no column that separates them. Never report a query_people_data count as a count of voters.',
                ]
            : []),
          ...(peopleDataset.residentLayer === true
            ? [
                '  - Contact counts, saved lists and district records include people who signed themselves up for this office, and some of them matched the voter file. The source dimension’s "residentSignup" value selects the sign-ups that minted a person id; a matched sign-up counts as a voter. A count that includes residents is a count of the office’s people, not of its voter file.',
              ]
            : []),
        ]),
    '  - Never substitute a differently-defined dimension and report it as the answer. Voter Likelihood is not registration status. If the exact dimension is unavailable, say so and offer the closest available one by name.',
  ]
  return `DATA SOURCE ROUTING (apply before answering any count or data question about people in the district):\n${rules.join('\n')}`
}

export const DATA_SOURCE_ROUTING_RULES = dataSourceRoutingRules({
  base: 'voters',
})
