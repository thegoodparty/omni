import { z } from 'zod'

export const complianceSetupToolDefinitions = {
  readComplianceState: {
    description:
      "Read the campaign's durable compliance pipeline state from gp-api: the " +
      'canonical `stage`, the attached domain, the website id, any Peerly ' +
      'verification id, and any filing-review hold. Call this first on every ' +
      'run, including a resume: persisted state is the only idempotency ' +
      'primitive and it decides which steps you skip. The campaign comes from ' +
      'the run, never from you. Read-only.',
    input: z.object({}),
  },
  readWebsite: {
    description:
      "Read the campaign's website status and its attached domain. Submission " +
      'to Peerly is only allowed when `status` is `published` and `url` is set. ' +
      'Returns `data: null` when the campaign has no website yet. Read-only.',
    input: z.object({}),
  },
  searchDomains: {
    description:
      'Search the registrar for available campaign domains from the approved ' +
      'pattern catalog, which gp-api builds itself from the run. gp-api searches ' +
      'at the cheaper tier first ($10, or the run budget when lower) and, when ' +
      'nothing qualified and the run budget is above $10, retries once at the ' +
      'run budget. Returns only approved-TLD names, cheapest first. An empty ' +
      'candidate list is a `budget_exceeded` blocker; a `wait` means the checks ' +
      'could not complete. Read-only; safe to retry.',
    input: z.object({}),
  },
  purchaseDomain: {
    description:
      'Purchase one available campaign domain and attach it to the candidate ' +
      'website. Pass a name returned by searchDomains and the price it quoted: ' +
      'the cap gp-api applies is the tier that quote came from, so a later price ' +
      'rise is rejected instead of spending past what was searched. Idempotent ' +
      'per campaign: a repeat call for ' +
      'the same name returns `alreadyExisted: true`, which is not a failure. A ' +
      '`conflict` means another purchase holds the campaign or the name is no ' +
      'longer offered: reread compliance state, never buy a second name. A ' +
      '`domain_purchase_rejected` blocker means the registrar refused the order: ' +
      'terminal, never retried.',
    input: z.object({
      domain: z
        .string()
        .min(1)
        .describe('Exact domain name from searchDomains, e.g. voteforjane.run'),
      quotedPriceUsd: z
        .number()
        .positive()
        .describe('The price searchDomains returned for that name'),
    }),
  },
  publishWebsite: {
    description:
      "Publish the campaign's saved website so it serves live content to " +
      "CampaignVerify. gp-api re-applies the candidate flow's publish gate (real " +
      'bio, at least one genuine issue, contact email, a named owner) and fills ' +
      'contact details from the organization fallback; it never invents content. ' +
      'A `profile_incomplete` blocker means the saved profile cannot pass that ' +
      'gate: report it, never author content yourself. An already-published site ' +
      'returns `alreadyPublished: true`.',
    input: z.object({}),
  },
  verifyWebsiteLive: {
    description:
      'Verify the published campaign website is live and carries the sections ' +
      'TCR review requires. One fetch, no polling. `verified: false` carries ' +
      '`reason`: `unreachable` and `not_live` are a `wait` to end the run on; ' +
      '`redirect_loop` and `content_missing` are blockers. Call at most once per ' +
      'run.',
    input: z.object({}),
  },
  submitToPeerly: {
    description:
      "Submit the campaign's saved TCR registration to Peerly (identity, " +
      'profile, 10DLC brand, CampaignVerify request). gp-api reads every field ' +
      'from the persisted record; pass nothing. Only call it when the website ' +
      'reads `published` and verification passed this run, or the durable stage ' +
      'is already `ready_to_submit` / `awaiting_pin`. Idempotent: an existing ' +
      'identity is returned without a second submission, so `ok` is proof of ' +
      'submission. A `conflict` means a submission is in flight: reread state, ' +
      'never report it as success. `filing_review_hold` carries the stored ' +
      'failure reasons (a staff hold you must not clear); `peerly_rejection` ' +
      'means Peerly refused the data and must not be retried.',
    input: z.object({}),
  },
}
