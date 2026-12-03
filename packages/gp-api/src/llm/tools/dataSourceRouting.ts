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
    ...(peopleDataset.overlayOrgSlug === undefined
      ? []
      : peopleDataset.overlayOrgSlug.startsWith('eo-')
        ? [
            '  - Contact counts, saved lists and district records include this office’s imported contacts. Use get_uploaded_contact_counts, when available, for counts of uploaded contacts and uploaded email addresses.',
          ]
        : [
            '  - Contact counts and saved lists include new contacts added unless filtered. count_contacts gives newContactsCount separately; subtract it from count for the voter count. The source dimension can select only one group.',
          ]),
    '  - Never substitute a differently-defined dimension and report it as the answer. Voter Likelihood is not registration status. If the exact dimension is unavailable, say so and offer the closest available one by name.',
  ]
  return `DATA SOURCE ROUTING (apply before answering any count or data question about people in the district):\n${rules.join('\n')}`
}

export const DATA_SOURCE_ROUTING_RULES = dataSourceRoutingRules({
  base: 'voters',
})
