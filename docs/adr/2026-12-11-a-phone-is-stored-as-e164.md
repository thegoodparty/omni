---
title: A phone number is stored as E.164, and the read schema accepts what the column already holds
status: active
decided_by: [agent]
date: 2026-12-11
code: []
scope:
  - packages/contracts/src/shared/Phone.schema.ts
  - packages/contracts/src/users/**
  - packages/contracts/src/campaigns/TeamInviteMetadata.schema.ts
  - packages/gp-api/src/vendors/clerk/services/clerk-auth.service.ts
supersedes: []
superseded_by:
---

# A phone number is stored as E.164, and the read schema accepts what the column already holds

## Decision

`PhoneSchema` is the **write** schema: it accepts E.164, bare 10 digits, 11
digits with a leading 1, and formatted NANP input, and transforms every one of
them to E.164 through `libphonenumber-js` — the parser the vendor paths already
use. It strips only the separators a formatted number carries, so free text or an
extension is rejected rather than collapsing into a different number.

Bare digits have no country code, so only the two North American shapes are read
as +1. An 11-digit non-1 number or a foreign national number has no region to
infer and is rejected rather than guessed at: a foreign number names its own
country with a `+`. A `+` keeps the country it names when libphonenumber says the
number is real; a `+` in front of NANP digits that is not valid in the country
those digits spell (`+5551234567`) lost its country code somewhere, so it is read
as +1 rather than stored undialable.

A +1 number is checked against NANP's own shape, never libphonenumber, which
rejects exchanges a real carrier delivers. Only the area code is constrained; the
exchange rule is a follow-up, because enforcing it would reject input every form
in the product accepts today. Every other country has to be a number
libphonenumber reports as valid.

`StoredPhoneSchema` is the **read** schema: it only asks whether a value looks
like a phone number, so it accepts anything the column can already hold — Clerk's
own verified number, and rows written before this rule in whatever shape they
were entered. It never asks libphonenumber whether a number is real: a verified
E.164 number for a region the library does not know is a row it must accept.

The split exists because the two questions are different. A request body is
ours to canonicalize; a stored row is not, and a response that rejects one
500s the whole route through `ZodResponseInterceptor`.

## Context

`PhoneSchema` used validator's `isMobilePhone` with no locale, which checks the
value against every locale's pattern. It accepted `5551234567` and `+447700900123`
but rejected `+15551234567` — a real E.164 US number, because no locale's
pattern matches it in that shape. Clerk returns and stores E.164, so a user who
verified a phone with Clerk landed one on `User.phone`, and `GET /v1/users/me`
answered 500. `clerk-auth.service.ts` carried a comment saying so and skipped
the check for the verified number; the metadata path it did check kept the raw
digits.

The same schema gates the TCR filing phone (which is sent to Peerly and
CampaignVerify), the team-invite phone, and the candidate-website contact form.
Peerly's own brand submission already normalizes with
`parsePhoneNumberWithError(phone, 'US').number`; nothing else cared about the
stored shape, but nothing enforced one either.

## Alternatives rejected

- **Add a locale to `isMobilePhone`.** `isMobilePhone(v, 'en-US')` rejects bare
  `5551234567`, which every form in the product sends. `'any'` still rejects
  E.164 US — and its en-US pattern also rejects a 555 exchange a real carrier
  delivers, which is why +1 numbers are checked against NANP's shape instead.
- **Widen the schema to accept E.164 and store it verbatim.** Leaves two shapes
  on the column forever, so `phoneDigitsKey`-style comparisons and vendor
  boundaries keep re-deriving the same value.
- **One relaxed schema for both directions.** A read that accepts a shape the
  write can produce hides a typo on the way in; the write refines, the read
  tolerates. The team-invite metadata parses as stored for the same reason:
  a pending invite written before this rule carries a phone the write schema no
  longer accepts, and one bad field fails the whole object, which would make
  the invitation vanish instead of just dropping its phone.
- **Enforce NANP's exchange rule (a 0/1 exchange is not dialable).** It would
  reject numbers every existing form accepts, and ones already on rows and in
  flight; the write schema checks the area code only. Accepted cost: a bare
  `1235550100` or `0123456789`, which the old locale-less check happened to
  accept, is now rejected — those are not real numbers, and the tightening is
  the point of a shape check. The exchange gap is a data-cleanup follow-up, not
  a schema change.
- **Keep the hand-rolled digit counting.** It cannot tell a bare 10-digit
  national number from a `+` with NANP digits and no country code, which is the
  bug: `+5551234567` is stored unchanged and no vendor can dial it. It also
  guesses at an 11-digit non-1 number instead of refusing it. `libphonenumber-js`
  is already a dependency of every consumer, so the cost is one package.json
  line.

## Revisit if

A non-US market opens: a bare digit string has no country signal, so only the two
North American shapes are read as +1 and everything else must carry its own `+`.
That rule would have to become region-aware.
