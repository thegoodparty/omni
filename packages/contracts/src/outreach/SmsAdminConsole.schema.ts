import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'
import { P2P_SCRIPT_MAX_LENGTH } from './OutreachScript.const'
import { SMS_STANDARDS_RULE_VALUES } from './SmsStandardsRules.const'
import { AdminSmsQueueReviewSchema } from './SmsReview.schema'
import {
  mergeTagToken,
  type MergeTagChannel,
  type MergeTagId,
} from './MergeTag.const'
import {
  findCivicPanelJoinLine,
  findCivicPanelLeaveLine,
} from './CivicPanelJoin'

export { SMS_STANDARDS_RULE_VALUES }

// The CAS SMS console (gp-admin): approval queue, per-campaign monitor,
// and the message-standards verdict. gp-admin consumes these through the
// SDK, so every shape crossing that boundary lives here.

// Derived server-side from the spine's approval stamps + the live Peerly
// job. `awaiting_review` is the actionable state; `denied` stays visible
// until an edit (usually CAS's own) re-queues it or the campaign is
// canceled; `canvass_requested` means the send is booked with the vendor;
// `peerly_approved` means the vendor's own review confirmed it; `canceled`
// rows stay visible for the audit trail (who ended the send, and when);
// `sent` is a booked send whose send day has passed (the spine's
// `completed`) — a record of what went out, not a delivery confirmation.
export const SMS_APPROVAL_STATUS_VALUES = [
  'awaiting_review',
  'denied',
  'canvass_requested',
  'peerly_approved',
  'sent',
  'canceled',
] as const
export const SmsApprovalStatusSchema = z.enum(SMS_APPROVAL_STATUS_VALUES)
export type SmsApprovalStatus = z.infer<typeof SmsApprovalStatusSchema>

// Deterministic message-standards checks (the compliance half of the
// brief's Proposal B). The rule set is the CAS compliance list confirmed
// 2026-09-02: opt-out text, recipient name, candidate name, and the
// "Paid for by <committee>" disclaimer. Rule ids are stable identifiers
// the UI maps to copy.
export const SmsStandardsRuleSchema = z.enum(SMS_STANDARDS_RULE_VALUES)
export type SmsStandardsRule = z.infer<typeof SmsStandardsRuleSchema>

export const SmsStandardsVerdictSchema = z.object({
  passed: z.boolean(),
  failures: z.array(SmsStandardsRuleSchema),
})
export type SmsStandardsVerdict = z.infer<typeof SmsStandardsVerdictSchema>

// Pure and shared (compose advisory, server-side verdict, queue chip).
// Name rules match on TOKENS ("Jane" satisfies "Jane Doe"), since real
// scripts identify by first name while filings carry the full one. The
// candidate_name rule only runs when a name to match is supplied, and a
// name with no word of 3+ letters must then appear in full; the
// paid_for_by rule always requires the phrase, and additionally a
// committee token when the committee name is known (every campaign that
// can schedule an SMS has one, per the 10DLC requirement). Advisory in
// the staff queue: the human approval stays the gate.
// Hosts the texting vendor refuses outright: a message carrying one comes back
// as "Message cannot contain bit.ly links. Please correct your message." from
// job creation, which happens AFTER the candidate has been charged — so a
// shortener the vendor was always going to reject cost one candidate $634 and a
// second payment to get the send out (2026-09-30). This list is ours, not the
// vendor's, so it will drift: it covers the shorteners in wide use, and the
// vendor stays the backstop for anything newer.
//
// The host has to sit on its own: any non-word character may precede it (a
// space, but also `link:bit.ly/x`, `here,bit.ly/x`, `end.bit.ly/x`) and a word
// character may not follow it, nor a dot that starts a longer suffix. So `t.co`
// does not match inside `t.com`, `t.co.uk` or `is.gd.example.com`, and `bit.ly`
// does not match inside `mybit.ly` or `rabbit.lyric`. A sentence-ending period
// is still caught, because what follows it is a space, not a letter.
const LINK_SHORTENER_HOSTS = [
  'bit.ly',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'buff.ly',
  'rebrand.ly',
  'is.gd',
  'cutt.ly',
  'shorturl.at',
  'tiny.cc',
  'rb.gy',
  't.ly',
  'snip.ly',
  'tr.im',
  'clck.ru',
] as const

const LINK_SHORTENER_PATTERN = new RegExp(
  `(?:^|[^\\w-])(?:https?://)?(?:www\\.)?(?:${LINK_SHORTENER_HOSTS.map((host) =>
    host.replace(/\./g, '\\.'),
  ).join('|')})(?![\\w-])(?!\\.[a-z])`,
  'i',
)

// Bold and italic in a text are Unicode lookalike letters (the compose bar
// writes them), which no plain-text test matches. The word, link and name
// rules read the message through this, so a styled restricted word cannot
// slip past and a styled name still counts; the opt-out and disclaimer are
// checked as sent. Only that block is folded: NFKC on the whole
// message would also rewrite characters the candidate typed on purpose.
export const toPlainSmsText = (script: string): string =>
  script.replace(/[\u{1D400}-\u{1D7FF}]/gu, (char) => char.normalize('NFKC'))

// Words the texting vendor refuses outright. Like the shortener hosts above,
// the vendor checks this only at job creation, after the candidate has paid:
// "Message cannot contain the content-restricted word(s): 'sexual'" put a
// $192.61 hold on a candidate's card with nothing scheduled, and they paid
// again to send the reworded text (2026-10-15, ENG-11310). The vendor does
// not publish its list and has no endpoint to check a message before a job
// exists, so this list holds only the words prod has seen it refuse, and the
// vendor stays the backstop for the rest. "transfer" was refused the same
// way on 2026-10-22 (ENG-11439).
//
// Whole words, case-insensitive, matched as `findWords` matches a name:
// "(Stop2End)" is caught, "sexuality" is not, because nothing shows the vendor
// refuses it.
export const SMS_RESTRICTED_WORDS = ['sexual', 'stop2end', 'transfer'] as const

// The restricted words a script contains, so a refusal can name them.
export const findSmsRestrictedWords = (script: string): string[] =>
  SMS_RESTRICTED_WORDS.filter((word) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu').test(
      toPlainSmsText(script),
    ),
  )

// A link the texting vendor cannot deliver: a period or comma typed straight
// after it (the vendor keeps it as part of the address), or an address that
// is not well formed ("htps://", "https:/", "goodparty..org"). Like the
// shortener check, the vendor only fails these after the candidate has paid.
export type SmsUrlIssueKind = 'trailing_punctuation' | 'malformed'

export interface SmsUrlIssue {
  url: string
  issue: SmsUrlIssueKind
  // What to write instead: the address without its trailing punctuation.
  fixed?: string
}

// Bare domains are only read as links under these endings, so "St. Louis",
// "e.g." and "U.S." are never mistaken for one.
const BARE_DOMAIN_TLDS = [
  'com',
  'org',
  'net',
  'gov',
  'edu',
  'us',
  'io',
  'co',
  'info',
  'vote',
  'app',
  'me',
  'biz',
  'site',
  'page',
  'link',
  'ly',
]

const BARE_DOMAIN_PATTERN = new RegExp(
  `^[a-z0-9-]+(?:\\.[a-z0-9-]*)*\\.(?:${BARE_DOMAIN_TLDS.join('|')})(?=$|[^a-z0-9-])`,
  'i',
)
const SCHEME_LIKE_PATTERN = /^[a-z]+:\/|^[a-z]+\/\//i
const VALID_SCHEME_PATTERN = /^https?:\/\/(?!\/)/i
// Whatever ends the token after the address: punctuation, a closing bracket
// or quote, in any order ("(see janedoe.com).").
const TRAILING_CHARS = /[.,!?;:)\]"'”’>]+$/
const LEADING_WRAPPERS = /^[(\["'“‘<]+/

const isWellFormedHost = (host: string): boolean => {
  if (!/^[a-z0-9.-]+$/i.test(host)) return false
  const labels = host.split('.')
  if (labels.length < 2) return false
  if (labels.some((label) => !label || /^-|-$/.test(label))) return false
  return /^[a-z]{2,}$/i.test(labels[labels.length - 1] ?? '')
}

const isLinkLike = (token: string): boolean =>
  SCHEME_LIKE_PATTERN.test(token) ||
  /^www\./i.test(token) ||
  BARE_DOMAIN_PATTERN.test(token)

// Where each link sits in the message, so the composer can keep bold and
// italic off it.
export const findSmsLinks = (
  script: string,
): { start: number; end: number }[] =>
  [...script.matchAll(/\S+/g)].flatMap((match) => {
    const lead = LEADING_WRAPPERS.exec(match[0])?.[0].length ?? 0
    const token = toPlainSmsText(match[0].slice(lead))
    if (token === '' || token.includes('@') || !isLinkLike(token)) return []
    const start = match.index + lead
    return [{ start, end: match.index + match[0].length }]
  })

export const findSmsUrlIssues = (script: string): SmsUrlIssue[] =>
  script
    .split(/\s+/)
    .map((token) => token.replace(LEADING_WRAPPERS, ''))
    .filter((token) => token !== '' && !token.includes('@'))
    .flatMap((styled): SmsUrlIssue[] => {
      const token = toPlainSmsText(styled)
      const schemeLike = SCHEME_LIKE_PATTERN.test(token)
      if (!isLinkLike(token)) return []
      // A styled link is not a link a phone can open.
      if (token !== styled) return [{ url: styled, issue: 'malformed' }]
      const tail = TRAILING_CHARS.exec(token)?.[0] ?? ''
      const url = token.slice(0, token.length - tail.length)
      // Only punctuation typed right after the address breaks it; a bracket
      // or quote first, then a period, is how sentences end.
      const unwrapped = url + (/^[.,!?;:]+/.exec(tail)?.[0] ?? '')
      const address = url.replace(/^https?:\/\//i, '')
      const host = address.split(/[/?#:]/)[0] ?? ''
      if (
        (schemeLike && !VALID_SCHEME_PATTERN.test(url)) ||
        !isWellFormedHost(host) ||
        // "www.janedoe" has no ending of its own, so `www` alone is not one.
        (/^www\./i.test(host) && host.split('.').length < 3)
      ) {
        return [{ url: unwrapped, issue: 'malformed' }]
      }
      return url === unwrapped
        ? []
        : [{ url: unwrapped, issue: 'trailing_punctuation', fixed: url }]
    })

// A name's words of 3+ letters, in their original case. Whole-word
// matching (`findWords`) is already case-insensitive, and lowercasing first
// is not safe for it: "İ".toLowerCase() is two characters ("i" plus a
// combining dot), so "İlker" lowercased no longer matches "İlker" in a
// script.
const nameWordsOf = (names: (string | null | undefined)[]): string[] =>
  names
    .filter((name): name is string => !!name)
    .flatMap((name) => name.split(/\s+/))
    .map((token) => token.trim())
    .filter((token) => token.length >= 3)

// Lowercased, for the substring checks that compare against a lowercased
// script (the committee half of paid_for_by).
const nameTokensOf = (names: (string | null | undefined)[]): string[] =>
  nameWordsOf(names).map((token) => token.toLowerCase())

export const checkSmsStandards = (
  message: string,
  context: { candidateNames?: string[]; committeeName?: string | null } = {},
): SmsStandardsVerdict => {
  const script = toPlainSmsText(message)
  const failures: SmsStandardsRule[] = []
  // The opt-out and the disclaimer are checked as sent: a carrier reads the
  // lookalike letters, not the plain ones they fold to.
  const lower = message.toLowerCase()

  // Whole word, as deriveSmsProtectedParts matches it: "reply stoppage"
  // must fail here rather than pass with nothing for Improve to keep.
  // A quoted STOP ("Reply "STOP" to opt out") is the same instruction, so a
  // person retyping the line is not held to our exact punctuation.
  if (!/reply\s+["'“”‘’]?stop\b/i.test(message)) {
    failures.push('opt_out_line')
  }
  if (!script.includes('{first_name}')) {
    failures.push('first_name_token')
  }
  // Whole words, as deriveSmsProtectedParts finds the name: "chen" inside
  // "kitchen" is not an identification, and a verdict that accepted it
  // would show the rule met with nothing for Improve to keep.
  // The full name first, then its words of 3+ letters, exactly as the lock
  // looks for it. A short name ("Al Bo") has no such words, so it must
  // appear in full: before, it passed this rule with no name in the script.
  const candidateNames = (context.candidateNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean)
  const candidateTokens = nameWordsOf(candidateNames)
  const namesCandidate =
    candidateNames.some((name) => findWords(script, name) !== null) ||
    candidateTokens.some((token) => findWords(script, token) !== null)
  if (candidateNames.length > 0 && !namesCandidate) {
    failures.push('candidate_name')
  }
  const committeeTokens = nameTokensOf([context.committeeName])
  const hasPaidForBy = /paid\s+for\s+by/i.test(message)
  const hasCommitteeToken =
    committeeTokens.length === 0 ||
    committeeTokens.some((token) => lower.includes(token))
  if (!hasPaidForBy || !hasCommitteeToken) {
    failures.push('paid_for_by')
  }
  if (message.length > P2P_SCRIPT_MAX_LENGTH) {
    failures.push('length')
  }
  if (LINK_SHORTENER_PATTERN.test(script)) {
    failures.push('link_shortener')
  }
  if (findSmsRestrictedWords(script).length > 0) {
    failures.push('restricted_word')
  }
  if (findSmsUrlIssues(message).length > 0) {
    failures.push('invalid_url')
  }

  return { passed: failures.length === 0, failures }
}

// What Improve keeps word for word so a rewrite cannot take a message out of
// compliance: for each rule above, the exact text in `script` that
// satisfies it. It lives beside `checkSmsStandards`, takes the same inputs
// and finds text the same way, so a rule change moves the lock and the
// verdict together.
//
// Each part is the minimum its rule tests for, with one exception: the
// paid-for-by disclaimer is the phrase AND the committee as one unit. A gap
// between them would let wording change what it says ("Paid for by no one
// at Friends of Sarah Chen") while the rule, which only needs both present,
// still passed. Anything a state adds goes after the unit.
//
// A rule the script already fails yields no part: there is nothing to lock,
// and the verdict is what tells the candidate. `length` never yields one:
// it is a count, not text.
export type SmsProtectedPart =
  | {
      rule: 'first_name_token'
      kind: 'token'
      tagId: MergeTagId
      text: string
    }
  | {
      // civic_panel_join is not a standards rule: no send fails for lacking
      // it. It is locked because the reply reader only recognizes JOIN on a
      // send that carries the exact sentence. civic_panel_leave is locked
      // for the same reason one step removed: the create stamps the send as
      // offering LEAVE only when the exact sentence is in it.
      rule:
        | Exclude<SmsStandardsRule, 'first_name_token' | 'length'>
        | 'civic_panel_join'
        | 'civic_panel_leave'
      kind: 'phrase'
      text: string
      // Where the locked copy starts in the script. The same words can
      // appear twice (a body quoting the opt-out line), and the copy chosen
      // here is the one to lock, not the first one a search would find.
      start: number
    }

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Whole words only, unlike the verdict's substring test: locking "chen"
// inside "kitchen" would freeze a word that is not the candidate's name.
// Letter lookarounds rather than `\\b`, which only knows ASCII letters and
// would never match a name like "Élodie".
const findWords = (script: string, words: string): RegExpExecArray | null =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(words)}(?![\\p{L}\\p{N}])`,
    'iu',
  ).exec(script)

export const deriveSmsProtectedParts = (
  script: string,
  context: {
    candidateNames?: string[]
    committeeName?: string | null
    // Which merge-tag form the send uses: Peerly `{first_name}`, Serve
    // `{{first_name}}`.
    channel?: MergeTagChannel
    // The surface's own `ignoredStandardsRules`; Serve ignores paid_for_by.
    ignoredRules?: readonly SmsStandardsRule[]
  } = {},
): SmsProtectedPart[] => {
  const ignored = new Set(context.ignoredRules ?? [])
  const parts: SmsProtectedPart[] = []

  if (!ignored.has('first_name_token')) {
    const text = mergeTagToken('first_name', context.channel ?? 'peerly')
    if (script.includes(text)) {
      parts.push({
        rule: 'first_name_token',
        kind: 'token',
        tagId: 'first_name',
        text,
      })
    }
  }

  // The disclaimer first, because the committee often carries the
  // candidate's name ("Friends of Sarah Chen"), and the name has to be found
  // outside it: inside, the disclaimer already locks it, and the copy the
  // candidate actually wrote ("it's Sarah") would go unlocked.
  // Found even when the surface ignores paid_for_by (Serve), so the name
  // search still skips it: a name that only appears inside a disclaimer the
  // surface does not enforce must not get locked there. Only the lock itself
  // is gated on the rule.
  let disclaimer: { start: number; text: string } | null = null
  {
    // The composer writes the disclaimer as the message's closing line, so
    // a body that also says "paid for by" must not claim the lock: the
    // last occurrence that names the committee wins, otherwise the last one.
    const phrases = [...script.matchAll(/paid\s+for\s+by/gi)]
    const committee = context.committeeName?.trim()
    const unitAt = (phrase: RegExpExecArray | RegExpMatchArray) => {
      const index = phrase.index ?? 0
      const after = script.slice(index + phrase[0].length)
      if (committee) {
        // Any run of non-letters between them: "Paid for by Friends", "Paid
        // for by: Friends", "Paid for by - Friends" all name the committee.
        // The period that closes the line goes with it, so neither an edit
        // nor Improve can leave the disclaimer unpunctuated.
        const named = new RegExp(
          `^[^\\p{L}\\p{N}]+${escapeRegExp(committee)}\\.?`,
          'iu',
        ).exec(after)
        return named ? { start: index, text: phrase[0] + named[0] } : null
      }
      // No committee to name (not recorded yet): the unit runs to the end
      // of its line, so whatever the line names stays as written, periods
      // in it included ("St. Louis"). It stops short of an opt-out on the
      // same line, which is a part of its own.
      const line = /^[^\n]*/.exec(after)?.[0] ?? ''
      const optOutAt = line.search(/\s+reply\s+["'“”‘’]?stop\b/i)
      const rest = (optOutAt === -1 ? line : line.slice(0, optOutAt)).trimEnd()
      return { start: index, text: phrase[0] + rest }
    }
    const last = phrases[phrases.length - 1]
    if (committee) {
      disclaimer =
        phrases
          .map(unitAt)
          .filter((unit) => unit !== null)
          .pop() ?? (last ? { start: last.index ?? 0, text: last[0] } : null)
    } else if (last) {
      disclaimer = unitAt(last)
    }
  }

  if (!ignored.has('candidate_name')) {
    const withoutDisclaimer = disclaimer
      ? script.slice(0, disclaimer.start) +
        ' '.repeat(disclaimer.text.length) +
        script.slice(disclaimer.start + disclaimer.text.length)
      : script
    // Every copy of the committee too, not just one that follows "Paid for
    // by": "Paid for by the committee, Friends of Sarah Chen" leaves the
    // committee outside the unit, and its "Sarah Chen" would otherwise win
    // the full-name match over the candidate's own "it's Sarah".
    //
    // Unless the committee IS the candidate's name ("Sarah Chen" for Sarah
    // Chen): then every copy of it is also the name they wrote, and masking
    // them all would leave nothing to lock.
    const committee = context.committeeName?.trim()
    const committeeIsName = (context.candidateNames ?? []).some(
      (name) => name.trim().toLowerCase() === committee?.toLowerCase(),
    )
    const outside =
      committee && !committeeIsName
        ? withoutDisclaimer.replace(
            new RegExp(escapeRegExp(committee), 'giu'),
            (match) => ' '.repeat(match.length),
          )
        : withoutDisclaimer
    // The full name as written when it is there; otherwise the first of its
    // words the script uses, since scripts often identify by first name.
    const names = (context.candidateNames ?? []).filter(Boolean)
    const found =
      names.map((name) => findWords(outside, name.trim())).find(Boolean) ??
      nameWordsOf(names)
        .map((token) => findWords(outside, token))
        .find(Boolean)
    if (found) {
      parts.push({
        rule: 'candidate_name',
        kind: 'phrase',
        text: found[0],
        start: found.index,
      })
    }
  }

  if (disclaimer && !ignored.has('paid_for_by')) {
    parts.push({
      rule: 'paid_for_by',
      kind: 'phrase',
      text: disclaimer.text,
      start: disclaimer.start,
    })
  }

  {
    const join = findCivicPanelJoinLine(script)
    if (join) {
      parts.push({
        rule: 'civic_panel_join',
        kind: 'phrase',
        text: join.text,
        start: join.start,
      })
    }
  }

  {
    const leave = findCivicPanelLeaveLine(script)
    if (leave) {
      parts.push({
        rule: 'civic_panel_leave',
        kind: 'phrase',
        text: leave.text,
        start: leave.start,
      })
    }
  }

  if (!ignored.has('opt_out_line')) {
    // The last one: the composed opt-out line closes the message, and a body
    // that mentions replying STOP earlier must not take the lock from it.
    const optOut = [
      ...script.matchAll(
        /reply\s+["'“”‘’]?stop\b["'“”‘’]?(?:\s+to\s+opt[\s-]?out)?\.?/gi,
      ),
    ].pop()
    if (optOut) {
      parts.push({
        rule: 'opt_out_line',
        kind: 'phrase',
        text: optOut[0],
        start: optOut.index ?? 0,
      })
    }
  }

  return parts
}

export const SmsApprovalQueueItemSchema = z.object({
  id: z.number(),
  campaignId: z.number(),
  campaignSlug: z.string(),
  candidateName: z.string().nullable(),
  // The HubSpot company owner (the campaign's assigned success person),
  // resolved best-effort at read time; null when unassigned or the CRM
  // read failed.
  assignedPa: z.string().nullable(),
  name: z.string().nullable(),
  createdAt: zCoerceDate(),
  sendAt: zCoerceDate().nullable(),
  scheduledLocalDate: z.string().nullable(),
  // The candidate's chosen wall-clock send time ("HH:mm"), applied in each
  // contact's local timezone as the Peerly window start at approve. Null on
  // rows created before the field existed (approve falls back to 09:00).
  scheduledLocalTime: z.string().nullable(),
  script: z.string().nullable(),
  imageUrl: z.string().nullable(),
  textCount: z.number().nullable(),
  billableTextCount: z.number().nullable(),
  // A free-texts send never records a checkout session.
  paid: z.boolean(),
  approvalStatus: SmsApprovalStatusSchema,
  approvedAt: zCoerceDate().nullable(),
  approvedBy: z.string().nullable(),
  deniedAt: zCoerceDate().nullable(),
  deniedBy: z.string().nullable(),
  deniedReason: z.string().nullable(),
  canvassRequestedAt: zCoerceDate().nullable(),
  adminEditedAt: zCoerceDate().nullable(),
  adminEditedBy: z.string().nullable(),
  // Set when the candidate edited the text themselves before approval.
  candidateEditedAt: zCoerceDate().nullable(),
  canceledAt: zCoerceDate().nullable(),
  canceledBy: z.string().nullable(),
  canceledByAdmin: z.boolean(),
  // Set when staff moved the send to a replacement vendor job (one the
  // console made, or one made by hand at the vendor and linked); the old
  // job's id is kept for lookups in the vendor's own console.
  jobReplacedAt: zCoerceDate().nullable(),
  jobReplacedBy: z.string().nullable(),
  previousJobId: z.string().nullable(),
  // The Peerly job the send follows now.
  jobId: z.string().nullable(),
  jobReplaceReason: z.string().nullable(),
  standards: SmsStandardsVerdictSchema.nullable(),
  review: AdminSmsQueueReviewSchema,
  // Live Peerly job readiness; null when the live read failed (the queue
  // must not 502 because one identity's vendor read did).
  job: z
    .object({
      status: z.string(),
      deliverabilityCheckError: z.string().nullable(),
      hasCanvassersScheduled: z.boolean(),
      peerlyApproved: z.boolean().nullable(),
      leadsRemaining: z.number().nullable(),
    })
    .nullable(),
})
export type SmsApprovalQueueItem = z.infer<typeof SmsApprovalQueueItemSchema>

export const SmsApprovalQueueResponseSchema = z.object({
  items: z.array(SmsApprovalQueueItemSchema),
})
export type SmsApprovalQueueResponse = z.infer<
  typeof SmsApprovalQueueResponseSchema
>

// Per-job counters mapped from Peerly's detailedstats read. Null when the
// vendor read failed — the monitor renders what it has.
export const SmsAdminJobStatsSchema = z.object({
  sentTotal: z.number(),
  receivedTotal: z.number(),
  delivered: z.number(),
  deliveryFailed: z.number(),
  deliveryUnconfirmed: z.number(),
  totalCost: z.number(),
})
export type SmsAdminJobStats = z.infer<typeof SmsAdminJobStatsSchema>

export const SmsAdminDetailResponseSchema = z.object({
  item: SmsApprovalQueueItemSchema,
  stats: SmsAdminJobStatsSchema.nullable(),
})
export type SmsAdminDetailResponse = z.infer<
  typeof SmsAdminDetailResponseSchema
>

// The texting vendor's prepaid account, read live for the console header
// so ops sees the balance where they already work (nobody opens the
// vendor's UI since the console shipped, so credits ran down unseen,
// 2026-10-01). `balance` goes negative as the vendor extends credit, up
// to `creditLimit`. Null when the vendor read failed — the page renders
// "unavailable", never a 502.
export const SmsVendorAccountSchema = z.object({
  balance: z.number(),
  creditLimit: z.number(),
  readAt: zCoerceDate(),
})
export type SmsVendorAccount = z.infer<typeof SmsVendorAccountSchema>

export const SmsVendorBalanceResponseSchema = z.object({
  account: SmsVendorAccountSchema.nullable(),
})
export type SmsVendorBalanceResponse = z.infer<
  typeof SmsVendorBalanceResponseSchema
>

// The M2M token identifies gp-admin, not the human — the acting admin's
// identity rides in the body. Peerly's request_canvassers initials are
// derived server-side from the Peerly API login (the vendor validates
// them against the requesting user), so they don't ride here.
export const ApproveSmsOutreachRequestSchema = z.object({
  approvedBy: z.string().min(1).max(255),
})
export type ApproveSmsOutreachRequest = z.infer<
  typeof ApproveSmsOutreachRequestSchema
>

export const DenySmsOutreachRequestSchema = z.object({
  deniedBy: z.string().min(1).max(255),
  reason: z.string().min(1).max(2000),
})
export type DenySmsOutreachRequest = z.infer<
  typeof DenySmsOutreachRequestSchema
>

// Admin cancel runs the same unwind as the candidate's (vendor job
// deleted, refund, promo restore) and additionally records who ended it.
export const CancelSmsOutreachRequestSchema = z.object({
  canceledBy: z.string().min(1).max(255),
})
export type CancelSmsOutreachRequest = z.infer<
  typeof CancelSmsOutreachRequestSchema
>

// CAS's fix path: staff correct the message in place, then approve. Any
// prior decision (including a denial) is wiped so the approve is a fresh
// call on the edited text.
export const EditSmsOutreachRequestSchema = z.object({
  script: z.string().min(1).max(P2P_SCRIPT_MAX_LENGTH),
  editedBy: z.string().min(1).max(255),
})
export type EditSmsOutreachRequest = z.infer<
  typeof EditSmsOutreachRequestSchema
>

// Staff reschedule: all three fields derive from one picker — sendAt is the
// instant, scheduledLocalDate the calendar day Peerly's job window and
// canvasser booking use, and scheduledLocalTime the wall-clock time that
// window opens at in each contact's local zone (the same HH:mm the candidate
// picks in the product, and the value Peerly books). The time is optional so
// a day-only reschedule still works and leaves the stored time alone; when it
// is sent it replaces the candidate's choice, which is the point. Coherence is
// validated loosely (the day is the picker's own reading of the same choice);
// the future-send check lives server-side where "now" is authoritative.
export const EditSmsOutreachDateRequestSchema = z.object({
  sendAt: zCoerceDate(),
  scheduledLocalDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use yyyy-MM-dd')
    .refine(
      (value) => !Number.isNaN(Date.parse(value)),
      'Not a real calendar day',
    ),
  scheduledLocalTime: z
    .string()
    .regex(/^\d{2}:[0-5]\d$/, 'scheduledLocalTime must be HH:mm')
    // The same 09:00-20:00 window a candidate may pick in, enforced by the
    // product's own create schema: Peerly's fixed compliance close is 21:00,
    // so a later start would collapse the window to nothing.
    .refine(
      (time) => time >= '09:00' && time <= '20:00',
      'scheduledLocalTime must be between 09:00 and 20:00',
    )
    .optional(),
  editedBy: z.string().min(1).max(255),
})
export type EditSmsOutreachDateRequest = z.infer<
  typeof EditSmsOutreachDateRequestSchema
>

// Why staff replaced a send's vendor job. The console offers these as
// fixed choices; "other" carries the staff member's own words. The stored
// reason is the label, or that text for "other".
export const SMS_JOB_REPLACE_REASON_LABELS = {
  bad_sending_number: 'Peerly flagged the sending number',
  delivery_failure: 'Peerly delivery failure',
  message_or_schedule_change: 'Message or schedule change',
  other: 'Other',
} as const
export const SmsJobReplaceReasonSchema = z.enum(
  Object.keys(SMS_JOB_REPLACE_REASON_LABELS) as [
    keyof typeof SMS_JOB_REPLACE_REASON_LABELS,
    ...(keyof typeof SMS_JOB_REPLACE_REASON_LABELS)[],
  ],
)
export type SmsJobReplaceReason = z.infer<typeof SmsJobReplaceReasonSchema>

const requireOtherReason = (
  value: { reason: SmsJobReplaceReason; otherReason?: string },
  ctx: z.RefinementCtx,
) => {
  if (value.reason === 'other' && !value.otherReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['otherReason'],
      message: 'Say why the job is being replaced',
    })
  }
}

// Staff replace a send's vendor job before it sends (e.g. the vendor flags
// the sending number): the current job is canceled and a new one made from
// the row's stored script, image, identity and list, on the day picked.
// Same picker pair as the date edit.
export const ReplaceSmsOutreachJobRequestSchema = z
  .object({
    sendAt: zCoerceDate(),
    scheduledLocalDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use yyyy-MM-dd')
      .refine(
        (value) => !Number.isNaN(Date.parse(value)),
        'Not a real calendar day',
      ),
    // The job the admin saw when they chose to replace it. A retry after
    // the replacement landed names a job the send no longer has, and is
    // refused instead of replacing the new job too.
    currentJobId: z.string().min(1),
    reason: SmsJobReplaceReasonSchema,
    otherReason: z.string().trim().min(1).max(500).optional(),
    replacedBy: z.string().min(1).max(255),
  })
  .superRefine(requireOtherReason)
export type ReplaceSmsOutreachJobRequest = z.infer<
  typeof ReplaceSmsOutreachJobRequestSchema
>

// Staff already made the replacement job by hand at the vendor: point the
// send at that job instead of making another.
export const LinkSmsOutreachJobRequestSchema = z
  .object({
    jobId: z.string().trim().min(1).max(64),
    currentJobId: z.string().min(1),
    reason: SmsJobReplaceReasonSchema,
    otherReason: z.string().trim().min(1).max(500).optional(),
    linkedBy: z.string().min(1).max(255),
  })
  .superRefine(requireOtherReason)
export type LinkSmsOutreachJobRequest = z.infer<
  typeof LinkSmsOutreachJobRequestSchema
>

export const SmsTestMessageRequestSchema = z.object({
  // E.164-ish: digits with optional leading +, 10-15 digits.
  phone: z
    .string()
    .regex(/^\+?\d{10,15}$/, 'Use digits only, e.g. +15551234567'),
})
export type SmsTestMessageRequest = z.infer<typeof SmsTestMessageRequestSchema>

export const SmsTestMessageResponseSchema = z.object({
  sent: z.boolean(),
})
export type SmsTestMessageResponse = z.infer<
  typeof SmsTestMessageResponseSchema
>

// Staff queue the Win reply backfill: reads Peerly's reply reports for every
// Win send in retention and writes the missing reply text. A dry run counts
// only. The result lands in the logs, so the response is just the job id.
export const SmsReplyBackfillRequestSchema = z.object({
  dryRun: z.boolean(),
})
export type SmsReplyBackfillRequest = z.infer<
  typeof SmsReplyBackfillRequestSchema
>

export const SmsReplyBackfillResponseSchema = z.object({
  jobId: z.string(),
})
export type SmsReplyBackfillResponse = z.infer<
  typeof SmsReplyBackfillResponseSchema
>
