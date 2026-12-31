# Recommended lists

When a Win candidate creates an outreach in the product, they pick a **channel**
(SMS, robocall, phone banking, door knocking) and then an **intent** (introduce
myself, persuade likely voters, invite to a local event, encourage early voting,
election day turnout). This feature turns that pair into one or more
**recommended voter lists** — each a `VoterFileFilter` the candidate can accept,
edit, and send against.

The same universes are listed on the voter data page before any channel is
picked — the **global** lists, with no contactability cut — and a candidate can
start an outreach from one there. See [The voter data page](#the-voter-data-page).

**Two independent gates, and they are not the same mechanism.** Win-only is a
permanent product restriction, not a rollout setting: the endpoint refuses
Serve (`eo-`) organizations, and the affinity and ideology filter dimensions
are Win-only at the API boundary. The `win-recommended-lists` flag is separate
and controls only UI visibility during rollout. Turning the flag off never
opens the feature to Serve, and turning it on never bypasses the Win check.

## Background and division of labor

The voter universes are Nigel's model, written up in ClickUp ("TDD:
Recommended list universe definitions"). This document is the **implementable
reduction** of that model, and it deliberately diverges from it — see
[What this cuts from the source model](#what-this-cuts-from-the-source-model).
The two most consequential constraints driving those cuts:

1. **A recommendation must be expressible as a saved `VoterFileFilter`.** That
   model ANDs across dimensions and ORs only within one dimension, so a
   universe that unions across dimensions cannot be saved. Every universe here
   is a plain conjunction.
2. **Nothing in the product can cap a list at N people.** Outreach resolves its
   audience from the saved filter (`outreachMaterialization.service.ts`), and
   `VoterFileFilter` has no size column. So any sizing rule expressed as "the
   top N voters by propensity" is computable but unstorable.

**A prerequisite, not history.** An earlier, unrelated `recommendedLists`
module is still live in `gp-api` on `main`: `RecommendedListsModule` is
registered in `app.module.ts`, and its controller owns
`GET campaigns/mine/recommended-lists` — the **identical route** this feature's
endpoint uses. It serves door-knocking aggregates from Win's
`mart_win_agents.win_agent_voters` warehouse behind an async snapshot, has no
webapp consumer, and shares no code with this feature.

PR #1648 deletes it in full. **That PR must merge before this feature's
endpoint is wired**, or the two collide at module registration. Don't resurrect
the old module, and don't build around it.

## Verified data facts

Every recommendation resolves against
`goodparty_data_catalog.mart_gp_api.gp_api_voters` — the mart every CRM voter
filter query hits, ~219M rows, 367 columns. It carries exactly two `hf_`
columns and **zero `hs_` columns**, so no Haystaq modeled score is available
here without a data-platform change.

| Column                                                      | Type    | Coverage                                                                                      |
| ----------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `Voter_Status`                                              | STRING  | No nulls. `Super` 35.9%, `Likely` 17.6%, `Unreliable` 20.2%, `Unlikely` 23.9%, `Unknown` 2.5% |
| `Voter_Independent_Affinity`                                | BOOLEAN | **No nulls.** 66.45% true                                                                     |
| `hf_ideology_general`                                       | STRING  | 59.9% fill. `Conservative` 51.2M, `Liberal` 45.7M, `Moderate` 34.2M, null 87.9M               |
| `Voter_Turnout_Probability`                                 | DOUBLE  | ~97.5%. Not referenced anywhere in gp-api                                                     |
| `Residence_Addresses_AddressLine`                           | STRING  | **100% populated**, which is why there is no address filter                                   |
| `VoterTelephones_CellPhoneFormatted` / `_LandlineFormatted` | STRING  | Sparse                                                                                        |
| `County`, `Precinct`, `City`, `City_Ward`                   | STRING  | Precinct has gaps — see the gotcha below                                                      |

**`Voter_Status` is a fixed bucketing of `Voter_Turnout_Probability`**, not a
separate construct: `Super` is p ≥ 0.75, `Likely` 0.50–0.75, `Unreliable`
0.25–0.50, `Unlikely` < 0.25, `Unknown` is p null. The cut points are absolute
and national, so unlike a within-district percentile the same label means the
same probability everywhere. In a high-turnout district nearly everyone is
`Super`; in a low-turnout one nearly nobody. That is a known and accepted
tradeoff.

## Propensity bands

The three bands every universe below is built from. `Unknown` is never
included in any band — 2.5% of voters with no probability at all, and nothing
to say about them.

| Band       | `voterStatus` values | Median share of a district |
| ---------- | -------------------- | -------------------------- |
| `reliable` | Super, Likely        | 51%                        |
| `high`     | Super                | 15%–45%                    |
| `mid`      | Likely, Unreliable   | 26%–56%                    |

**There is deliberately no wider band.** Super + Likely + Unreliable measured a
median **72%** of a district across 26 sampled real districts, reaching 82%,
and in 10 of 26 the resulting list was ≥75% of every registered voter. In
PA-12 that is 435,661 of 529,131 people. A list that size is the contact
database, not a recommendation. `Unreliable` alone carries a median 21% of that
bloat, which is why it is excluded from `reliable`.

### `reliable` is a November band, so it scales with the electorate

There is exactly **one** voter-level turnout score in the people API, and every
row of it is modelled for the November general of the current even year. Since
`Voter_Status` is an absolute cut on that one score, `reliable` is calibrated to
a **November electorate** — and calibrated well: across 3,378 upcoming November
races the band's size is a median **1.01×** the race's projected turnout, which
is the property the design wants.

An off-cycle election draws roughly half that electorate. The voter contact goal
(`3 × votesNeededToWin`, so ~1.5× projected turnout) halves with it; the band
does not move at all. Measured across 4,218 upcoming races:

| `electionCode`     | Races | Median ratio to contact goal | Over goal | Over 2× |
| ------------------ | ----- | ---------------------------- | --------- | ------- |
| `General`          | 3,378 | 0.67                         | 0.8%      | 0.1%    |
| `LocalOrMunicipal` | 836   | **1.27**                     | **62.9%** | 21.4%   |

Off-cycle races were **94.6%** of every over-goal recommendation. So
`reliableBandFor` narrows `reliable` to `high` (Super alone, p ≥ 0.75) for any
race whose `electionCode` is a known non-`General` value, which brings off-cycle
lists to a median 0.83× the contact goal and 1.26× projected turnout.

`high` specifically, and not a new threshold, because a recommendation has to
stay something the candidate could have built themselves: `voterStatus` is an
inclusion array over four labels, so the only cutoffs it can express are 0.25,
0.50 and 0.75.

Three things this does **not** do:

- **The GOTV and event bands don't move.** `mid` and `belowHigh` sit
  deliberately _below_ the likely-voter screen because chasing near-certain
  voters on election day is wasted contact, so their off-cycle analogue is not
  simply one notch tighter. The event variants are already at `high`.
- **An unresolved race keeps `reliable`.** A null `electionCode` means the race
  didn't resolve (no `raceId`, no row, an election-api outage) — not that it has
  no electorate; the mart tags every served race. Rather than quietly narrow a
  race we can't classify, the fallback is today's wider band. This is a
  reversible decision, marked in `recommendedListsUniverse.util.ts`.
- **It doesn't fix the denominator.** 7.9% of races stay over goal even at
  p ≥ 0.75, because some off-cycle turnout projections are implausibly low (one
  projects 70 ballots in a city of 12,961 registrants whose last municipal
  election drew 821). That is a turnout-model problem, tracked separately.

One consequence worth knowing: because the vote-goal floor below is a share of
the same goal, a narrower band means a handful of off-cycle lists that used to
clear the floor now fall under it and aren't offered. That is the floor working
as intended — a Super-only list too small to move the race isn't worth a card —
but it means this change can reduce the _number_ of cards an off-cycle campaign
sees, not just their size.

## The intent universes

Each intent yields **one to three** recommendations. Multiple recommendations
per intent is intended; most intents will surface one or two in practice,
because the support-status variants are empty until a campaign has done
outreach and the ideology variants require a target bucket that many campaigns
won't have.

Support state comes from the CRM, not the voter file — `SupportStatusService`
resolves it from `contact_interaction_door_knock.support_answer` and
`contact_interaction_phone_banking.support_answer`, the only two tables that
carry an answer. `unsure` rolls up to `undecided`.

| Intent           | Variant                 | `voterStatus`                | Other filters                                                                  |
| ---------------- | ----------------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| Introduce myself | `introNeverIded`        | reliable †                   | `supportStatus` = unknown                                                      |
| Persuade         | `persuadeAffinity`      | reliable †                   | `affinity` = true                                                              |
| Persuade         | `persuadeIdeology`      | reliable †                   | `ideology` = target bucket                                                     |
| Persuade         | `persuadeUndecided`     | reliable †                   | `supportStatus` = undecided                                                    |
| Invite to event  | `eventSupporters`       | —                            | `supportStatus` = supporter                                                    |
| Invite to event  | `eventAffinity`         | high                         | `affinity` = true, `supportStatus` in (supporter, undecided, unknown, refused) |
| Invite to event  | `eventIdeology`         | high                         | `ideology` = target bucket, same support exclusion                             |
| Early voting     | `earlyVoteSupporters`   | —                            | `supportStatus` = supporter                                                    |
| Early voting     | `earlyVoteAffinity`     | —                            | `affinity` = true, early vote likely ‡                                         |
| Early voting     | `earlyVoteIdeology`     | —                            | `ideology` = target bucket, early vote likely ‡                                |
| Election day     | `electionDaySupporters` | Likely, Unreliable, Unlikely | `supportStatus` = supporter                                                    |
| Election day     | `electionDayAffinity`   | mid                          | `affinity` = true                                                              |
| Election day     | `electionDayIdeology`   | mid                          | `ideology` = target bucket                                                     |

† `reliable` only for a November general. Any known non-`General`
`electionCode` narrows these four to `high` — see
[`reliable` is a November band](#reliable-is-a-november-band-so-it-scales-with-the-electorate).

‡ Early vote likely = `Early_Vote_Status` in (Very likely, Likely): the
higher of Haystaq's early-in-person and vote-by-mail scores, at 80 or above
and 55 or above. It replaces the turnout band rather than adding to it. See [Early voting is its own audience](#early-voting-is-its-own-audience-and-its-own-window).

Notes on specific rows:

- **`supportStatus` = unknown means never ID'd**, not "we have a row with no
  answer." The filter resolves it by excluding everyone with any non-null
  answer, which is the correct semantics over the full voter universe. See the
  comment on `SupportStatusService.personIdsByStatus`.
- **The support exclusion on the event variants** (`supporter, undecided,
unknown, refused`) is the inclusion-list expression of "not a known opponent
  supporter." `supportStatus` is an inclusion array, so a negation is written
  as its complement.
- **The event supporter and early-vote supporter variants carry no propensity
  band.** A known supporter is worth inviting or banking regardless of how
  reliably they vote.
- **Election day's supporter variant excludes `Super` on purpose.** A
  near-certain voter needs no turnout reminder; the whole point is chasing the
  supporters who don't reliably show up.

### Early voting is its own audience, and its own window

The modelled early-vote variants screen on early-vote likelihood instead of
turnout: `Early_Vote_Status` Very likely or Likely, saved as the
`earlyVoteVeryLikely` and `earlyVoteLikely` booleans, in place of the
`reliable` band. Someone who tends to vote early is the audience whether or
not they vote reliably. The supporter variant is not screened at all: every
supporter is worth asking to vote early, including those for whom it would be
new. That makes it the same universe as `eventSupporters`, so the global set
keeps whichever comes first in display order.

These lists used to duplicate the persuade and event lists, differing only by
message, because the mart had no early-vote score (v1 declined
`hf_likely_vbm` for exactly that gap). `Early_Vote_Status`
(gp-data-platform #1215) closes it. It takes the higher of `hs_likely_ev` and
`hs_likely_vbm` because either route puts the vote in before Election Day.
The two buckets are the top ~59% of the file nationally, and like every
Haystaq score they are relative to the voter's state.

**The window gates only the global set.** The voter data page's
recommended-for-you cards (no channel, no intent) show the early-vote variants
only from early voting's start until two days before Election Day, and inside
that window rank them right after the introduce list and ahead of persuade
(`globalVariantOrder`). The start is BallotReady's earliest `EARLY_VOTING`
OPEN milestone for the race's election, else Election Day minus 14 days, the
same fallback the campaign plan uses. No election date, no window. A flow
whose purpose is early voting, and a task deep link that names a variant,
always get the lists: the candidate asked for them. Start outreach on the
early-vote task opens the flow at its purpose step like every other task.

At launch, 92% of Pro campaigns voting on 2026-11-03 had a BallotReady
early-voting start. 2027 elections have almost none yet, so they run on the
fallback until BallotReady publishes them.

## Channel refinements

The channel never changes the universe. It only adds a contactability filter,
and for door knocking a precinct restriction.

| Channel       | Refinement                           |
| ------------- | ------------------------------------ |
| SMS           | `hasCellPhone`                       |
| Robocall      | `hasAnyPhone`                        |
| Phone banking | `hasAnyPhone`                        |
| Door knocking | the top 3 precincts for that variant |

Email is not a channel — the product doesn't support email outreach, and there
is no email column in L2 or in the mart. Social and "write my own message" get
no recommendation.

The intent arrives as the outreach flow's **purpose** slug. Those were three
divergent per-channel vocabularies (SMS and robocall shared one, phone banking
had its own, door knocking had none at all), so this feature consolidates them
onto the SMS list — `introduce_myself`, `persuade_voters`, `event_invite`,
`early_voting`, `election_day_turnout`, `custom` — and maps that one list to
the five intents. `custom` and social's `issue_update` map to no intent and
therefore get no recommendation.

Measured yield: SMS retains 58%–74% of a list, phone 70%–85%.

`hasAnyPhone` is a within-dimension OR (cell present OR landline present) and
so is expressible. It is **not** the same as setting `hasCellPhone` and
`hasLandline` together, which ANDs to "has both."

**`hasAnyPhone` only became persistable in the filter-dimensions PR (#1678).**
On `main` it is a count-only wire filter, deliberately absent from
`voterFilterBaseSchema`, so a robocall or phone-banking recommendation has no
storable representation of "cell OR landline" until that PR lands. It adds
`has_any_phone` to `voterFileFilter.prisma` alongside affinity and ideology.
Another reason #1678 gates this work.

## Door-knocking precinct selection

**The top 3 precincts by matching voter count, descending.** Rank the
variant's own matching voters by `county|precinct` — by **plain count**, not
density — exclude voters with no precinct, and take the first three. There is
no accumulation, no adaptive N, and no district-wide fallback. `LIMIT 3` in the
SQL is the whole narrowing mechanism.

Precincts are only unique within a county, so the persisted `precincts` column
encodes `county|precinct` pairs.

Three is a reasonable walk list because our precincts are typically small, and
it is what the source model has always specified — `anchorTurfs()` ranks by
voter count descending and takes the top 3.

**An adaptive door target was tried and removed.** The rule was "take
precincts until the cumulative count reaches 10,000," and **86% of districts
never reach it** — so accumulation exhausted every precinct in the ranking and
the door list silently equalled the whole district. Door knocking's only
narrowing mechanism was inert almost everywhere. The 10,000 figure was also
justified as "roughly a week of canvassing," which is wrong by an order of
magnitude: at 15 doors an hour it is about 667 canvasser-hours.

One thing that will bite:

- **Exclude voters with no precinct.** They otherwise collapse into a single
  synthetic `COUNTY|` key that ranks like a real precinct. Between 0 and 17,140
  voters per district (CA statewide 17,140, IN-1 941, AL-6 812). Where that
  bucket is large it wins the ranking and sends a canvasser to an undefined
  geography. Still load-bearing.

## Minimum size floor

**One floor, expressed as a share of the race's vote goal: 25% of
`votesNeededToWin`.** A list holding less than a quarter of the votes the
candidate needs cannot move the race, so it isn't worth offering. It is
race-relative on purpose — two candidates needing 400 and 40,000 votes in
similarly sized districts are not owed the same minimum, which is the property
an absolute count was a poor substitute for.

This is _not_ a share of the district. That share is nearly constant across
district size — it is a property of the L2 turnout model, not of the district —
so a district-relative floor either passes everything or fails everything.
Share of the vote goal is a different quantity entirely.

**Two families are exempt from the floor entirely, not held to a smaller one:**

- **Door knocking.** A door list is three precincts by construction, so
  precinct size sets how big it is and the race has nothing to say about it.
  Judging a walk against a whole race's vote goal would suppress nearly every
  door list.
- **The id'd-supporter variants** — `eventSupporters`, `earlyVoteSupporters`,
  `electionDaySupporters`. Each always appears beside a larger recommendation
  for the same intent, so a small supporter list is additive rather than the
  candidate's only option. The registry's `supporterBased` flag is what marks
  them, and a test cross-checks that flag against each variant's own universe
  so the two cannot drift apart. `eventAffinity` is the near miss the check
  exists for: its support clause carries `supporter` among four values as an
  exclusion list, and a looser test would hand it an exemption it hasn't
  earned.

**A vote goal that doesn't resolve exempts a variant too.** No `raceId` on the
campaign, no Race row in election-api, an election-api outage, or a
non-positive win number all yield no goal — and there is then nothing to take a
share of. The recommendations still ship; `voteGoalShare` is omitted from each
of them.

**An empty list is always dropped, floor or no floor.** A card offering nobody
is worse than no card, and it is a real case: a campaign with real supporters
can still count zero once a channel's contactability filter is applied. The
`supportStatus`-resolves-to-nobody short-circuit does not cover that, so the
zero check is separate and explicit.

Omit, don't show-and-warn.

**Where the vote goal comes from, and its standing caveat.**
`RaceContextService.getRaceContext` — the client that already fetches
win-number data, reused rather than duplicated — supplies
`win_number_effective`, resolved **once per request** inside the existing
concurrent fan-out rather than as a serial hop in front of it.
`win_number_effective` **assumes a single seat**, so an at-large or multi-seat
race overstates the goal and the floor is correspondingly _more permissive_
there. Known and accepted; not fixed here.

## Candidate ideology

The ideology variants need a per-campaign **target bucket** — one of
`progressive`, `moderate`, `conservative` — to match against
`hf_ideology_general`. When there is no bucket, **every ideology variant is
hidden**, which is the common case for a campaign that hasn't filled in its
onboarding issues.

### Input

All three onboarding story answers, which persist to two different places
(`useOnboardingStoryDraft.ts`):

| Onboarding step                    | Stored at                                              | Signal                                                                      |
| ---------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| "What issues do you want to solve" | `Website.content.about.issues[]` (title + description) | **Primary.** Stated positions in the candidate's own words                  |
| "Why are you running"              | `Website.content.about.bio`                            | Strong secondary                                                            |
| "What's your background"           | `CampaignStory.background`                             | Weak — the field is scoped to "childhood, career, community ties" by design |

Mechanically that is `RaceOpponentService.buildCandidatePlatform` (which
already reads bio + issues, and is the shared reader the opponent-research path
uses) plus a `CampaignStory` read. Do not add a second reader.

The website `about` surface **is** the onboarding surface, not a Pro-only
marketing artifact. Coverage confirms it: in August 2026, 562 of 569 new
websites carried a bio and 467 carried at least one titled issue, against
45%–65% bio coverage before July. So ideology's reach is roughly 82% of
recently onboarded candidates.

### Output and storage

A three-value bucket or null. **Not a 0–1 score** — the voter column has
exactly three values, so a continuous score gets bucketed on arrival and its
resolution discarded. Confidence, if we want it, comes from self-consistency
across repeated runs, not from a number the model reports about itself.

A `CampaignIdeology` satellite with `campaignId @unique`, mirroring
`CampaignStory`'s shape:

| Field        | Purpose                                                    |
| ------------ | ---------------------------------------------------------- |
| `bucket`     | nullable enum                                              |
| `evidence`   | the text the model cited for its placement                 |
| `inputHash`  | hash of the concatenated input; the invalidation mechanism |
| `model`      | which model produced it                                    |
| `computedAt` | timestamp                                                  |

Computed **lazily** on the first recommendation request that needs it, and
recomputed when `inputHash` changes. Not on a TTL, not per request, and not on
story save — a campaign that never opens the outreach flow should never cost an
LLM call.

### Prompt contract

Three rules, all borrowed from the `race_opponent_actions` agent because
they're already load-bearing there:

1. **Work only from the provided text.** No general knowledge about this
   person. Candidates are often locally known and the model must not import
   outside beliefs about them.
2. **Abstain freely.** Return null when the text is thin, purely biographical,
   or genuinely doesn't place.
3. **Cite the evidence.** Every placement names the specific text it rests on.

**Abstaining is the most important property of this classifier.** The
expensive failure is not calling a progressive a conservative — it is silently
defaulting to `moderate` when the text says nothing political, because
`moderate` is a plausible-looking bucket covering 34M voters and nobody would
ever notice. Null must be common. A near-zero abstain rate on thin inputs means
the prompt is broken, not good.

### The measurement seam

The candidate is placed from their own platform text by an LLM. Voters are
placed by Haystaq's behavioral model. Same three words, two different
instruments — a candidate we call progressive and a voter Haystaq calls
`Liberal` may not be commensurable at all.

Not fixable, only hedgeable. This is the same seam the shipped issue-alignment
copy already lives with, and it takes the same hedge: the list is framed as a
hypothesis to test in the field, never as a fact about those voters.

### Evaluation

Shipping behind the flag without a formal eval is accepted. Before the flag
comes off, two things:

- **Measure the abstain rate** over a few hundred real campaigns and eyeball
  ten placements. Nearly free, and the abstain rate _is_ the feature's reach.
- **A human gold set** — ~40 real platforms, three people bucket each
  independently, and **report inter-rater agreement before model accuracy.** If
  humans only agree 60% of the time, the axis is ill-posed and that is the
  finding.

Note ideology fill varies far more by district than the national 59.9%
suggests: 44% in Campti Town, LA and 45% in AL-6 against 82% in Ann Arbor Ward 2. Every ideology variant inherits that as a hidden size multiplier, so two
similarly-sized districts can produce ideology lists differing 2x for coverage
reasons alone.

## The endpoint

`GET campaigns/mine/recommended-lists?channel=<channel>&intent=<intent>&variant=<variant>`

Three shapes of request, all optional params:

- **`channel` + `intent`** — a flow's audience step. The intent's variants,
  cut and priced for the channel. A channel with no intent returns `[]`
  (`custom` and social's `issue_update` map to no intent).
- **No `channel`** — the voter data page. Every intent's variants as the
  global universes: no contactability cut, no `estimatedCostCents`, the
  normal vote-goal floor. The early-vote variants are gated by
  date and reordered here (see
  [Early voting is its own audience](#early-voting-is-its-own-audience-and-its-own-window)).
  Two intents can still describe the same universe, so a global response
  collapses equivalent filters and keeps the first in display order. An `intent` alongside narrows it to that intent's universes.
- **`variant`** — one universe by registry key, regardless of intent, cut for
  the channel if one is given. This is how a flow entered from the voter data
  page fetches the recommendation it arrived with: the purpose the candidate
  then picks must not hide it. **Held to no size floor, only the zero check**:
  the candidate already chose it where its global count cleared the floor, a
  channel's cut can take it under (SMS keeps 58%-74% of a list), and dropping
  it here would open the flow with nothing.

The free election-eve robocall offer (`freeOfferElectionEveRobocall`) is the
one variant that breaks these rules. See
[The free robocall offer variant](#the-free-robocall-offer-variant).

Returns an ordered array of recommendations. Each carries the unsaved filter
shape plus everything the card displays:

| Field                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `variant`            | the registry key, e.g. `persuadeAffinity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `intent`             | the intent the variant belongs to. Provenance (`recommendedIntent`) and the accept event carry this, not the purpose the candidate picked to reach the card — the two differ for a recommendation carried in from the voter data page                                                                                                                                                                                                                                                                                            |
| `filter`             | the unsaved `VoterFileFilter` shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `count`              | contactable size after the channel refinement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `voteGoalShare`      | `count` over `votesNeededToWin`. Omitted — not nulled — when the vote goal can't be resolved. Deliberately unbounded above: a list can hold several times the votes a race needs                                                                                                                                                                                                                                                                                                                                                 |
| `estimatedCostCents` | per-contact cost x count, in cents, from the same pricing utils the checkout charges from (`textPricing.util.ts` at 35 tenth-cents, `robocallPricing.util.ts` at 45). SMS and robocall only — phone banking and door knocking are volunteer-run and the field is omitted rather than zero, since "$0" reads as free where the truth is "not applicable". Robocall prices the calls portion alone: the $2 caller-ID number fee is charged once per run, not per contact, and no pre-purchase screen puts it in an estimate either |
| `copy`               | `{ title, criteriaSummary }` with placeholders filled                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `existingFilterId`   | set when this recommendation already exists as a saved list                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Behavior:

- **Nothing is persisted at recommendation time.** The `VoterFileFilter` row is
  created on submit, through the existing audience-step name flow.
- **Every count shares a scan.** One request sizes its variants from a single
  `COUNT_IF` statement that scans the district once, with one column per
  variant. When an org's inlined id sets would push that statement past the
  byte budget, the variants split across a few under-budget statements rather
  than one oversized statement failing every card. A statement that fails is
  retried per variant, so a slow or oversized variant still costs only its own
  card. Door knocking is the exception, where each variant needs its own
  precinct ranking instead.
  Show a loading state. The vote goal resolves alongside the district lookup in
  the hop before the counts, since the size floor gates on them. No caching in
  v1, which is why the scan matters: a page view recomputes every size it
  shows.
- **Refuse `eo-` organizations.**
- **Variants under the floor are omitted**, per the rules above.

### The free robocall offer variant

`freeOfferElectionEveRobocall` is the list for the Nov 3, 2026 precinct
experiment (`src/robocallFreeOffer/`). It is served only to a campaign
`RobocallFreeOfferService.resolveOffer` says has the offer, and its filter is
every landline voter in that campaign's treatment precincts, filled in by
`withOfferPrecincts`. Without treatment precincts it is never served, so it
can never widen to the whole district.

- **Never in an intent's set.** A `channel` + `intent` request leaves it out,
  even for `electionDay`.
- **Robocall and the voter data page only.** It comes back for
  `variant=freeOfferElectionEveRobocall` with `channel=robocall` or no channel,
  and it leads the global set. Any other channel never gets it.
- **No size floor and no `estimatedCostCents`.** A price on a card labelled
  free reads as a charge.
- **The global set never fails because of it.** If the offer can't be
  resolved, the card is left out and the rest still returns.

`GET campaigns/mine/robocall-offer` is the one answer every webapp surface
gates on: `{ eligible, variant, count, coveredCalls }`, where `count` is this
list sized for robocall. The first call for an eligible campaign assigns its
precincts. Every call that finds the offer also makes sure the campaign has
the offer's plan task (the webapp's Home shows the offer as that task), once
the plan's default rows exist; the launch script relies on the same call.

A list saved from the offer is locked (`firstUsedForOutreachAt`), because the
offer's promotion code is bound to it. Each campaign gets a single-use Stripe
promotion code on the coupon named by `ROBOCALL_FREE_OFFER_COUPON_ID`, and
gp-api applies it to the robocall draft automatically. At apply and at
authorize, the code is checked again against this exact list and the
campaign. With the env var unset (prod until launch), the offer is off
everywhere. Payment detail is in
`packages/gp-api/src/outreach/docs/robocall-payment.md`.

## The voter data page

`/dashboard/contacts` (Win only) lists the global universes above its saved
lists (`gp-webapp` `app/dashboard/contacts/crm/recommended/`). The section
renders nothing when nothing qualifies, a Pro notice for a non-Pro campaign,
and its own error node on a 502/504.

**Details** on a card that already matches a saved list opens that list's own
detail sheet. Otherwise it opens a sheet built from the recommendation itself,
with every section the saved-list sheet has: the filter summary, demographics
and reachability from `POST /v1/contacts/list-detail` (the same aggregates as
a saved list, computed for the inline filter the count endpoint already
accepts), the two history tiles and the history section reading empty (nothing
has been sent to a list that does not exist), and a Download. That Download is
`GET /v1/campaigns/mine/recommended-lists/:variant/download`: the route
resolves the variant's global universe (`RecommendedListsService.globalFilterFor`
— ideology bucket and election code included, so it is the same universe the
card counted) and streams it through `ContactsService.downloadFilter`, the
saved-list CSV path fed an inline filter, always as individual voters. It
refuses an `eo-` org, 400s an unknown variant, and 404s an ideology variant
the campaign has no bucket for.

**Send outreach** saves nothing. It opens the page's "Choose a channel" sheet
(`crm/shared/channelPicker/`), which lists every channel with how many of the
list it can reach and what that costs, and each row links into the outreach
hub with that flow named (`?compose=text|robocall|phoneBanking|social`, door
knocking straight to its create flow) and the audience beside it: `?listId=`
when the recommendation already matches a saved list, `?recommended=<variant>`
otherwise. The chosen flow fetches the variant for its own channel from open.
It also skips "What do you want to do?": the card's intent is the answer,
so the flow opens on its audience step with the purpose that intent maps
onto (`purposeForRecommendedVariant`, the inverse of the purpose map, over
the contracts' `RECOMMENDED_LIST_VARIANT_INTENT`), and a channel that drafts
on purpose pick (phone banking) drafts for it exactly as a tap would.
On its audience step the recommendation arrives already chosen, as the
prototype has it: the saved list selected if the candidate already has it,
otherwise its card reads pressed with Continue carrying the recommendation's
count for that channel, and nothing asks for a name. Continue saves the list
under the recommendation's own title and moves on; tapping the card instead
opens the naming drawer, for a candidate who wants to rename it first. Door
knocking applies it to its draft the same way and paints the card pressed.
The card is listed under "Recommended for you" whatever purpose was picked.

### Dedupe against existing lists

Don't recommend a list the organization already has; return the existing one
instead, so accepting a recommendation twice doesn't create a duplicate.
A card that names a saved list reads pressed whenever that list is the
picked one, on every channel and in door knocking, so taking it never looks
like a tap that did nothing.

**Compare normalized filter payloads, not rows.** `voterFileFilter.utils.ts`
already converts a saved row into the voter filter payload — a small object
holding only the dimensions actually set. Two lists are the same list when
their payloads match. That is the right comparison because it is the code path
that already defines what a filter _means_: null and false collapse
automatically, since neither appears in the payload.

Two caveats. Arrays need deterministic ordering before comparison. And support
status, contacts-made and activity conditions resolve outside the payload, so
those three compare off the row.

## Provenance and analytics

Four nullable columns on `VoterFileFilter`:

| Column                | Purpose                                                   |
| --------------------- | --------------------------------------------------------- |
| `recommendedVariant`  | registry key; null means user-built                       |
| `recommendedChannel`  | the channel that produced it                              |
| `recommendedIntent`   | the intent that produced it                               |
| `recommendedModified` | whether the candidate edited the filter before submitting |

Channel and intent are recoverable from the `Outreach` row today, but a filter
can be reused across many outreaches, so the originating context is worth
pinning at creation.

`recommendedModified` is the highest-signal field of the four: accepting a
recommendation and then changing two filters tells us more than either
accepting or rejecting it. Because the row is created on submit, we can diff
the submitted filter against what we recommended.

Reuse tracking is already free — `firstUsedForOutreachAt` exists, and the
`Outreach` rows pointing at a filter give the return count.

Fire an analytics event on select/continue carrying the variant, count,
vote-goal share, and accepted-as-is vs accepted-and-edited. Follow the
`instrument-analytics-event` skill.

## Copy

A static registry of `{ title, criteriaSummary }` per variant, with
`{placeholder}` tokens filled by a code-side step. **No serve-time LLM.**

Rules that hold the house voice:

- "moderate to high propensity voters," never "likely voters."
- Never name the model, the column, or a score cutoff.
- Ideology copy carries hypothesis framing — a lean to test, not a fact.
- No sub-geography language on any channel but door knocking.

## What this cuts from the source model

Listed so nobody helpfully reimplements them.

| Cut                                                         | Why                                                                                                                 | Cost                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every top-level OR                                          | Not expressible as a saved filter                                                                                   | Rewrites the event and election-day universes, whose union branches were load-bearing                                                                                                                                                                                                                                                                    |
| Within-district turnout percentiles                         | Not a filter dimension; only the four `Voter_Status` bands are                                                      | Bands are absolute, not district-relative                                                                                                                                                                                                                                                                                                                |
| The `3 × votesNeededToWin` cut                              | Computable, but there's nowhere to store "the top N by propensity"                                                  | Lists are not _sized_ to the race — two candidates needing 400 and 40,000 votes in similar districts get the same list. Two things claw back some of it: the vote-goal floor makes the race decide whether a list is offered at all, and the `reliable` band now steps down by `electionCode`, which sizes to the race's _electorate_ if not to its goal |
| County and city geography levels                            | You can't door-knock a county                                                                                       | None. `pickSubGeo` is gone; always precinct                                                                                                                                                                                                                                                                                                              |
| Geography on the event intent                               | We don't know the venue at recommendation time, so "densest 3 precincts" doesn't do the job its rationale claims    | Event invites aren't geographically targeted. Revisit if the flow starts collecting an event location                                                                                                                                                                                                                                                    |
| `regAddon` / `modeledIAddon` per-campaign party adjustments | `modeledIAddon` needs `hs_` columns absent from the mart; `regAddon` widens with an OR, which AND-only would invert | **The affinity list doesn't know who you're running against.** A candidate facing a lone Republican and one facing a lone Democrat get the same list. Best candidate for reinstatement once unions are on the table                                                                                                                                      |
| Opponent placement and district-lean gating on ideology     | v1 simplification                                                                                                   | No "target moderate when you and your opponent are at opposite extremes" case. The district-lean guard is partly redundant with the size floor anyway                                                                                                                                                                                                    |

## Gotchas

- **There is no _persisted_ address filter, deliberately.**
  `Residence_Addresses_AddressLine` is 100% populated — zero null or empty rows
  across 30.6M voters in CA, MD and LA — and a door-knocking refinement on it
  was a no-op in all 390 measured eval cells. So there is no
  `VoterFileFilter` column and no catalog entry, and the precinct restriction is
  the only thing that narrows a door list. The pre-existing _wire_ filter does
  survive (`PeopleFilters.schema.ts:249`, plus its SQL case) because it backs
  the reachability figure described next — don't go looking for it as though it
  were removed. Note this was already true before this feature: the `doorKnocking`
  built-in segment carries `filters: []` and has never filtered on address.
- **The shipped door-knock reachability figure is meaningless, and predates
  this work.** `buildListDetailAggregatesSql` emits
  `COUNT_IF(addressPresentSql()) AS doorKnocking`
  (`databricksVoterSql.util.ts:694`), which feeds the list-detail response and
  its tile. Because the column is 100% populated, that number always equals the
  list total. Don't build anything on it, and don't read it as a reachability
  signal. Fixing it changes an API response's meaning, so it needs its own
  decision: keep it and accept that it means "everyone", or drop the channel
  from the tile.
- **Precinct granularity isn't comparable across states.** IN-1 has 523
  precincts for 518k voters (~990 each); MD-2 has 244 for 547k (~2,240 each), so
  three precincts buys roughly twice the doors in Maryland. That is accepted
  rather than corrected: the alternative is sizing against a door count, which
  is the rule the 86% figure above killed.
- **The cost on the card must agree with the checkout, so it comes from the
  same utils.** `calcTextAmountInCents` / `calcRobocallAmountInCents` own the
  tenth-cent rounding, and that rounding rule is what makes the figure match
  what the candidate is actually charged. Don't re-derive the arithmetic. It is
  computed from the **channel-refined** count — the same count on the card,
  after the channel's contactability filter is merged into the filter — so the
  quote is for the people the channel can actually reach.
- **The filter UI is flag-gated but `filterDimensions.catalog.ts` is not**, so
  the AI assistant will advertise affinity and ideology before the wizard shows
  them.

## Open items

- Reconciliation with Nigel's revised model once he lands the AND-only rewrite.
  The propensity-band narrowing (dropping `Unreliable` from `reliable`), the
  precinct-count metric, and dropping event geography all need his sign-off.
- **The GOTV bands off-cycle.** The electorate step-down above moves only
  `reliable`. `mid` and `belowHigh` are calibrated to the same November-only
  turnout score and have the same mismatch in principle, but they sit
  deliberately below the likely-voter screen, so their off-cycle analogue isn't
  "one notch tighter" and nothing has measured them against the contact goal.
  Needs its own evidence.
- **Off-cycle turnout projections.** The 7.9% of races still over goal at
  p ≥ 0.75 are a turnout-model problem, not a band problem. Tracked separately.

## Where the eval lives

The 26-district sizing eval that killed the wide propensity band and showed
the address column carries no signal produced a per-district,
per-variant, per-channel CSV grid plus a re-runnable query script. It is scratch output, not
committed here. Re-run it after the universes change — they will.
