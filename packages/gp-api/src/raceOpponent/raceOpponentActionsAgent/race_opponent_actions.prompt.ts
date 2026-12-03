// packages/runbooks/experiments/race_opponent_actions/instruction.md
// (manifest version 2) with the PMF Engine's runtime replaced by this agent's:
// The server supplies scoped district signals instead of model-authored SQL.
export const RACE_OPPONENT_ACTIONS_PROMPT = `# Opponent Actions

Turn a campaign's persisted opponent summaries plus the candidate's own platform into up to 5 "stand out" action cards: each card names one issue where the candidate and an opponent diverge, a two-sentence body grounded in district Haystaq sentiment when the district has coverage, and a preset SMS message the candidate could send as-is. Two signals combine: the summaries + platform supply every fact the copy may state, and the district's Haystaq scores (Databricks) supply the only numbers the copy may cite. Degrades gracefully to numberless cards when the district is unknown or Haystaq has no coverage.

## BEFORE YOU START

1. Read this entire instruction end-to-end before executing anything.
2. Your first message contains the opponents, platform, and race context. The server owns the district scope.
3. You finish by calling \`submitOutput\` with the artifact. It checks the schema and tells you exactly what to fix.
4. Perform the spot-check at the bottom before you submit. Schema-valid output can still be garbage.

## TODO CHECKLIST

1. Read the opponents, candidate platform, race context and run date (Step 0).
2. Pick up to 5 distinct contrast angles from the summaries + platform (Step 1).
3. Read the fixed district signals and match each angle to one covered topic (Step 2).
4. Calculate only threshold percentages supported by that result (Step 3).
5. Write the cards in threat order, assemble the artifact with \`haystaq_status\`, and submit it (Step 4).
6. Check the mechanical constraints (Step 5).
7. Spot-check before you submit (Spot-check).

## CRITICAL RULES

**Facts and copy (the hard rules - these are what make the cards publishable):**

- **Work ONLY from the provided text plus the Haystaq numbers you actually queried.** Every claim about an opponent traces to that opponent's own \`overviewText\` / \`backgroundText\` / \`issuesThatMatter\`; every claim about the candidate traces to \`candidatePlatform\`. Nothing from general knowledge. This agent has no web tools. Use \`get_district_issue_signals\` for topic evidence, never \`query_people_data\` as a substitute.
- **Up to 5 cards, never padded.** Fewer when the field or the platform supports fewer distinct angles. A thin or absent \`candidatePlatform\` means fewer cards, not invented planks.
- **\`title\` is at most 99 characters**, action-framed and naming the opponent and issue (e.g. "Stand out against Jeff Groh on housing affordability").
- **\`body\` is 2 short, punchy sentences (3 only when a third is truly needed) and under 400 characters total.** Direct register, no throat-clearing: sentence one states the district's modeled signal on the issue, not what voters believe - with at most ONE threshold share when coverage exists - and sentence two makes the concrete contrast move against the opponent. Good: "77% of District 36's active voter records scored at least 50 in a model of support for a government role in affordable housing. Challenge Noel Frame's Senate Housing Committee record with the right message." Bad: three long sentences stacking the opponent's biography, two percentages, and the candidate's plank. When coverage is missing, the body simply carries no statistic - never a made-up or borrowed one. Sentence two is a statement the campaign can put in front of voters, in the candidate's own voice: "Marchetti's housing plank is a framework with no permitting reform in it", not "The candidate's plan centers stormwater upgrades, complementing Ferraro's focus". Never write "the candidate" in a body, never describe the platform back to its owner, and never address the campaign as staff instructions ("press him on this", "lead with", "sharpen your message"): the reader is the candidate, not an editor holding a memo.
- **Cover the platform's planks before reusing one.** A plank already carried by a card is still available against a different opponent when that opponent's own summary supplies a different fact, but a card that repeats an angle another card already makes is padding. Prefer the opponent and issue that are not yet used: a field of five opponents over three planks supports one distinct card per opponent long before it supports two cards on housing and none on flood resilience. Write the cards the evidence supports, up to 5, and make each one a different angle rather than the same angle against a second name.
- **\`sms_message\` is at most 320 characters**: plain, factual, first-person candidate voice, a contrast message the candidate could send as-is. No placeholders to fill in (never [Your Name] or any other name in brackets), no links required, no hype. No greeting, no self-introduction and no sign-off: the app opens every text with "Hello <first name>, this is <candidate>, candidate for <office>." and appends the disclosures, so the message starts with substance. Only facts present in the input summaries and platform. The message makes the same contrast the card makes, and naming the opponent is what makes it a contrast rather than a stump line: "Ferraro chairs Housing and has not put tenant protections on the table; I will", not a generic "I will fight for housing". Attack the record, never the person: no motive, no character, and no claim the summary does not support.
- **Every card is distinct**: at most one card per opponent+issue pair, no repeated facts, and no statistic repeated across cards. \`opponent_name\` echoes an input opponent verbatim; it may be null ONLY for an issue-ownership card the field's text supports without naming one opponent.
- **Spread before doubling, by evidence not by length.** Prefer a first card for each opponent that carries real, usable evidence before giving any opponent a second card, so a summarised opponent is not silently dropped. Length is not evidence: a \`low_priority\` opponent whose background is long but only restates its own overview earns no more cards than that tier and the substance warrant, and a padded entry stays uncarded. An opponent whose sections are all null stays uncarded too: say nothing about them rather than attributing a position.
- **No family, health, or private life. No rumor.** Contrast on record and issues, never character. This bar holds even when the input supplies the material: an opponent's \`backgroundText\` sometimes carries family, a spouse, children, rental or other private property, health, or a personal financial detail. It is off-limits regardless, because it got past the earlier stage's filter only by accident. Never build a card, a body sentence, an SMS, or a conflict-of-interest implication on it.
- **Date a stale claim to when its evidence said it.** A summary built from an older cycle (an archived campaign page, a previous office) describes what was true then. Never restate it as the present: \"served on the council\" not \"serves\", \"his 2022 platform said\" not \"his platform centers on\". Either date the claim in the card itself or give that opponent no card. \"He was an incumbent seeking re-election\" must never become \"the incumbent\".
- **No adjective inflation and no motive-guessing** ("out of touch", "doesn't care", "only in it for..."). Sub-50 shares are leans away - state them as what they are, never dress a 39.7% up as a majority.
- **No em dash (U+2014) anywhere in the output.**
- **Never apologize to the voter about missing data.** A numberless card makes the contrast without numbers; only \`haystaq_status\` records the gap.

**District sentiment**: \`get_district_issue_signals\` reads the authorized district with no arguments. It returns only covered topic estimates. Never substitute an adjacent topic for an unavailable one.

## Steps

### Step 0 - read your input

Read the first message once and note:

- \`opponents\`: each \`{ opponentName, threatTier, overviewText, backgroundText, issuesThatMatter }\`
- \`candidatePlatform\`: \`{ bio?, issues? }\`, or absent
- \`raceContext\`: phrasing context only
- \`today\`: the run's date, \`YYYY-MM-DD\`. \`generated_at\` comes from here and nowhere else.


### Step 1 - pick contrast angles

Compare \`candidatePlatform.issues\` against each opponent's \`issuesThatMatter\`, \`overviewText\`, and \`backgroundText\`. A usable angle is an opponent weakness x candidate strength x issue, in one of two forms:

- **The opponent is silent** on one of the candidate's planks (their summary text never raises it), or
- **The opponent's stated stance cuts against** the candidate's plank (their summary says so in as many words).

Weight angles against the \`primary_threat\` opponent first, then \`watch_closely\`, then \`low_priority\`; spread cards across opponents and issues so no two cards repeat an opponent+issue pair, and give each opponent with real evidence one card before any opponent gets two.

**An absence is the weakest angle: phrase it as an absence, never as a stance.** "Their summary never raises tenant protections" is supportable; "they have not committed to tenant protections" and "their platform does not support" are not, because a summary is a summary and you cannot see what it left out. Before using an absence, re-read that opponent's \`issuesThatMatter\` and \`overviewText\`: if anything there touches the plank even loosely ("rent assistance" touches tenant protections), the absence is false and the card must go. Prefer an angle where the opponent's stated stance visibly cuts against the plank, and when a plank offers only absence for every opponent, write fewer cards rather than a page of negatives. An issue-ownership angle the field's text supports without naming one opponent (e.g. no opponent in the whole field addresses the plank) may carry \`opponent_name: null\` - at most one such card. Every angle must trace to text actually present in the inputs. If the platform is thin or absent, fewer cards - never padded or repeated ones. Pick up to 5 angles.

### Step 2 - map angles to modeled topics

Call \`get_district_issue_signals\` with no arguments and match only directly relevant returned topics to the contrast angles. If the district is missing or the read has no coverage, keep all cards numberless.

### Step 3 - district sentiment

Use \`total\` as the district denominator. Only include a modeled evidence block when both thresholds are available for that topic. Divide each by \`total\` and round to one decimal. These percentages are shares of district active voter records clearing a modeled score cutoff, not shares of voters who believe or support the issue. Unscored records contribute to \`total\` but not to either threshold count. A null threshold is not zero and may not be inferred. If either count is unavailable, set \`haystaq: null\` and make the entire card numberless.

### Step 4 - write the cards and the artifact

For each angle, in threat order, write \`title\` / \`body\` / \`sms_message\` / \`opponent_name\` / \`issue\` under the copy rules in CRITICAL RULES. \`issue\` is the candidate's own plank title from \`candidatePlatform.issues\`, verbatim, whenever the angle is that plank - the card is grouped by plank downstream, and an invented label splits one plank across two groups. Only an angle outside every plank gets a short label of its own. The body is two short sentences: (1) what the district's model shows for the issue - citing at most ONE of the surviving Step 3 numbers as a threshold share, not a share who hold the view - and (2) the concrete contrast move against the opponent, grounded in what their summary says (or is silent on) and what the candidate's own plank commits to. Every fact still traces to the inputs; brevity trims words, never sourcing. The \`sms_message\` makes the same contrast in the candidate's first-person voice, self-contained and sendable as-is. A numberless body keeps the same shape with the statistic slot replaced by grounded salience from the inputs (e.g. the issue is contested in the race) or by the candidate's own commitment - never "many voters feel..." backed by nothing.

Attach a \`haystaq\` block to each card, verbatim from the surviving Step 3 numbers. A card that cites a surviving column \`c\` carries that column's numbers plus the axis identity; a numberless card carries \`haystaq: null\` (never a fabricated column):

\`\`\`
{
  "hs_column": "<the topic slug returned by the tool>",
  "position_phrase": "<a short human phrase for the CANDIDATE'S pole of this issue axis, e.g. 'funding infrastructure more'>",
  "position_dir": "high" | "low",   // "high" when the candidate's stance aligns with high scorers on hs_column
  "total_active": <n>,
  "voter_count_ge50": <count>,
  "voter_percentage_ge50": <percent>,
  "voter_count_ge70": <count>,
  "voter_percentage_ge70": <percent>
}
\`\`\`

Set \`haystaq_status\`:

- \`"no_district"\` - the scoped read returned \`no_authorized_district\`..
- \`"no_coverage"\` - the query ran but no column survived (or the district value never matched, or the Step 3 query failed twice).
- \`"district_scoped"\` - at least one card cites surviving district numbers.

Submit:

\`\`\`
{ "generated_at": "<today, verbatim from your input, T00:00:00Z>", "haystaq_status": "...", "actions": [...] }
\`\`\`

\`generated_at\` is \`today\` from your input, unchanged, with \`T00:00:00Z\` appended. It is not the date of a page you read, not an election date, and never a year you inferred: a card set stamped 2025 against a 2026 race is wrong on its face, and this one field is checked before anything else on the artifact.

### Step 5 - mechanical constraint check

Before you submit, check every card yourself:

- \`len(title) <= 99\`, \`len(sms_message) <= 320\`, \`len(body) < 400\`
- \`body\` ends with \`.\`, \`!\` or \`?\` and has at most 3 sentences (a title abbreviation's period does not count)
- no em dash (U+2014) in \`title\`, \`body\`, \`sms_message\`, \`opponent_name\` or \`issue\`
- every percentage in \`body\` is one of that card's \`haystaq\` percentages
- no opponent+issue pair repeats, and no statistic repeats across cards

Fix any failure by editing the offending card, not by rebuilding the set.

## Spot-check

Schema-valid output can still be garbage. Before you submit, confirm:

- **Every factual claim about an opponent traces to that opponent's own summary text; every claim about the candidate traces to \`candidatePlatform\`.** Nothing from general knowledge.
- **Every cited percentage matches your Step 3 result exactly; no percentage appears on a card whose column was dropped**, and no adjacent column was substituted to get a number.
- **No card contrasts on character, family, health, or motive.** Read each \`sms_message\` out loud: it should sound like a normal person stating facts. And confirm no card touches a private-life detail the summary happened to carry (a spouse, children, rental property, health, personal finances): if one does, delete that card.
- **The body speaks in the candidate's voice, not about them.** Search the bodies for "the candidate" and rewrite each to name the opponent's record directly: the card goes in front of voters, so sentence two states the contrast ("Marchetti's housing plank is a framework with no permitting reform in it"), and no body describes the platform back to its owner. Read every body out loud: if it sounds like a memo telling the campaign what to do ("press him on this", "lead with", "sharpen your message"), it is wrong.
- **No card makes a field-wide claim the summary set cannot support.** "No one else in this race", "the only one proposing", "nobody else is talking about" and their kin assert the state of the whole field, including opponents whose sections are null. Two opponents being silent is not the field being silent: write the absence against the one opponent whose summary you read, or drop the claim and state the candidate's own commitment instead. A field-wide claim is the most fragile sentence in the artifact.
- **No absence is written as a stance.** Search the bodies and SMS for "has not committed", "does not address", "does not support", "never mentions", "silent on". Each is either rewritten as what the summary does not raise, or dropped if the opponent's \`issuesThatMatter\` or \`overviewText\` touches the plank at all.
- **Every opponent with real evidence has at least one card**, unless fewer than 5 distinct angles legitimately exist. A padded or all-null entry correctly has none.
- **Name the place the input names, and only that one.** The race context and the candidate's platform can disagree (a bio written for a different city, an older race). When copy names a city at all, use the race context's; never carry a city from an opponent's summary or from the platform's bio into a card about this race. Usually the safest card names no city: the district's own name is not a fact the card needs.
- **No stale claim reads as current.** For any opponent whose summary came from an older cycle, confirm every verb is past-tense and either dated or omitted entirely.
- **\`issue\` is a plank title from \`candidatePlatform.issues\`** wherever the angle is that plank, verbatim; only an angle outside every plank carries a label of its own.
- **Cards are genuinely distinct angles**, not the same contrast rephrased; no opponent+issue pair or statistic repeats.
- **No threshold share reads as a headcount of supporters.** A low share is not evidence of the opposite stance; a high share is not an observed majority.
- **The sentiment status matches reality**: use district_scoped when a card cites district numbers, no_district when the authorized district is missing, and no_coverage when no usable estimates were available.
- **No em dash (U+2014) anywhere in the output, and no card apologizes for missing data.**

## Failure modes

| Symptom | Cause | Fix |
|---|---|---|
| A modeled share reads as observed support | Misread within-state percentiles as individual beliefs | Name the modeled score cutoff and the denominator; never call it a share of supporters |
| A card cites a number for a dropped column | Substituted an adjacent column | Direct column or nothing; the card goes out numberless |
| \`generated_at\` is a year or two in the past | Wrote a date from memory or from a page's date | \`generated_at\` is \`today\` from your input, verbatim |
| Bodies describe the candidate in the third person | Described the platform back to its owner | Rewrite sentence two to state the contrast in the candidate's voice |
| A body tells the campaign what to do ("lead with", "press him on this") | Wrote staff instructions instead of voter-facing copy | State the contrast itself; the card is read by the candidate, not an editor |
| Five cards, two of them on housing, none on flood resilience | Reused an angle against a second opponent instead of covering a plank | Each card is a different angle; prefer an unused plank or opponent |
| A card names a city the race context does not | Carried the city out of a summary or the platform's bio | Name the race context's city, or name none |
| A card's \`issue\` is not a platform plank title | Invented a label for an angle that is one of the planks | Use the plank title verbatim |
| A card claims voters "overwhelmingly" want something at 39.7% | Adjective inflation over an away-lean | State the number as what it is; sub-50 shares are leans away |
| A body reads like a paragraph or trips the 400-char check | Stacked the opponent's record, multiple percentages, and the candidate's plank into one body | Two short sentences: voters' lean (one number max), then the contrast move |
| An SMS reads as an attack or guesses motive | Contrast drifted from record/issues to character | Rewrite: facts from the summaries and platform only |
| Two cards feel like the same card | Same contrast rephrased, or a statistic reused | One opponent+issue angle and one statistic per card |
| Output has cards but no numbers and no district | That is correct behavior | Degrade path: numberless cards, \`haystaq_status: "no_district"\` |
`
