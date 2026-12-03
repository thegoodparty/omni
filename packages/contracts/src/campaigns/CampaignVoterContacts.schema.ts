import { z } from 'zod'

// What the Win Home's likely voters meter counts. `sent` is every contact
// interaction row the campaign's organization has (texts and robocalls a send
// materialized, door knocks and phone-bank calls logged, manual CRM logs),
// the same rows the CRM's "Contacts made" filter counts, plus delivered email
// recipients. `recorded` is what the candidate typed into "Record voter
// contacts" or a task's count, without social post views, which measure
// nobody reached.
export const CampaignVoterContactsSchema = z.object({
  sent: z.number().int().nonnegative(),
  recorded: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
})
export type CampaignVoterContacts = z.infer<typeof CampaignVoterContactsSchema>
