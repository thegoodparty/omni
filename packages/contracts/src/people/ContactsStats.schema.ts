import { z } from 'zod'

// One bucket of a demographic dimension in the district's voter file, as
// returned by GET /v1/contacts/stats.
export const ContactStatsBucketSchema = z.object({
  label: z.string(),
  count: z.number().int().nonnegative(),
  percent: z.number(),
})
export type ContactStatsBucket = z.infer<typeof ContactStatsBucketSchema>

const ContactStatsCategorySchema = z.array(ContactStatsBucketSchema)

// GET /v1/contacts/stats response — the district's voter counts and their
// demographic breakdown, shared by the contacts list rows, the district stat
// cards, the counts modal and the poll gates.
//
// This describes the WIRE payload, not gp-api's internal
// `ComputedDistrictStats`: the server serialises its `updatedAt: Date` and no
// response has ever carried `computedAt`, which the webapp's hand-written
// type required for months without anything checking it (ENG-11792). That is
// why the timestamp is optional here and nothing branches on it.
//
// `totalConstituents` is required and is the point of the schema: gp-api
// either sets it or refuses the request with VOTER_DATA_UNAVAILABLE, so a 200
// whose body lacks it did not come from the code we ship. Parsing this at the
// one query that fetches the payload turns such a body into a query error the
// readers already degrade, instead of a `toLocaleString` on undefined that
// takes the whole page down.
export const ContactsStatsSchema = z.object({
  districtId: z.string(),
  updatedAt: z.string().optional(),
  totalConstituents: z.number(),
  totalConstituentsWithCellPhone: z.number(),
  districtPopulation: z.number().nullable(),
  // Of totalConstituents, the people only a contact import added; absent
  // without one.
  newContactsCount: z.number().optional(),
  // Of totalConstituents, the people who signed themselves up for this
  // office; absent when the read does not join its residents. Zero is a real
  // answer, and it is what says the source filter's resident value would
  // match nobody.
  residentSignupCount: z.number().optional(),
  buckets: z.object({
    age: ContactStatsCategorySchema,
    homeowner: ContactStatsCategorySchema,
    education: ContactStatsCategorySchema,
    presenceOfChildren: ContactStatsCategorySchema,
    estimatedIncomeRange: ContactStatsCategorySchema,
  }),
})
export type ContactsStats = z.infer<typeof ContactsStatsSchema>
