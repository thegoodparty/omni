// The meeting-schedule prompt: the input is the first message, `webSearch` and
// `fetchPage` are the web tools, `renderPage` is the browser last resort, and
// `submitOutput` is the only artifact write. The deterministic checker's hint
// rule — a placeholder or per-meeting deep link is a warning — is folded into
// the spot-check so the run does not lose it.
export const MEETING_SCHEDULE_PROMPT = `# Meeting Schedule

Given a state + position/office name, find the **regular recurring public meeting schedule** for that body — the body \`office\` itself names, never a different body the same jurisdiction publishes (Step 2b) — and emit it as an iCalendar RRULE artifact. Output drives the gp-api meetings list endpoint, which projects future + past meetings deterministically from the RRULE. Both signals are required: the recurrence rule itself plus official-source citations proving it.

The position name (\`office\`) usually contains the jurisdiction (e.g. \`"Burnsville City Council Member"\` → Burnsville). When it doesn't (e.g. just \`"City Council"\` or \`"Mayor"\`), use the known district fields \`l2DistrictType\` / \`l2DistrictName\` when the input carries them: \`City\` / \`WAYZATA CITY\` means Wayzata. When the title is generic and no district is known, never pick a city by population — return \`status: "not_found"\` with the search trail in \`sources\`.

## BEFORE YOU START

1. Read this entire instruction end-to-end before executing anything.
2. Your input is the first message: \`state\`, \`office\`, \`today\`, the optional known district pair \`l2DistrictType\` / \`l2DistrictName\`, and, when a prior run left one, \`knownScheduleLocation\`. Read it once, up front.
3. You finish by calling \`submitOutput\` with the artifact. It checks the schema and tells you exactly what to fix.
4. Perform the spot-check at the bottom before you submit — schema-valid data can still be garbage.

## TODO CHECKLIST

1. Read your input. Capture \`state\`, \`office\`, \`today\`, \`l2DistrictType\` and \`l2DistrictName\`. Derive the jurisdiction (city / town / county) from the known district when present, else from \`office\`; never guess a city for a generic title. If \`knownScheduleLocation\` is present, hold it as the channel-0 hint for Step 2.
2. Try the channel-0 hint first when present; otherwise discover the official government site via \`webSearch\` (city/county domain, ideally \`.gov\` or \`.us\`). A hint is only a shortcut to a page, never evidence about which body that page schedules.
3. Fetch the agendas / meetings / city council page via \`fetchPage\`, confirm the body those pages belong to is the one \`office\` names (Step 2b), and read the recurrence it states.
4. If the page does not state a recurrence for the requested body, search the municipal code for that body’s meeting rules.
5. Determine local meeting time, IANA timezone, and typical duration.
6. Capture the official \`meeting_name\` (e.g. "City Council") and customary \`location\` (e.g. "City Hall Council Chambers, 200 Main St") from the same official source.
7. Encode the recurrence as an iCalendar RFC 5545 RRULE string. Do **not** include \`DTSTART\`. Use \`exdates\` and \`rdates\` for official dates the rule cannot express.
8. Collect every URL touched into \`sources\` with a one-sentence \`note\` per entry.
9. Set \`discovered_schedule_location\` to the best current prose for finding the schedule next time (prefer a URL to the parent page; see Step 8b).
10. Assemble the artifact and call \`submitOutput\`.
11. Perform the spot-check.

If after STEP 4 you cannot find an explicit recurring schedule from an official source **for the office's own body**, set \`status: "not_found"\` with empty string / \`0\` defaults for all schedule fields. A recurrence that belongs to another body in the same jurisdiction is not a schedule for this office, however easy it was to find. **You SHOULD still populate \`sources\` with the URLs you searched** so a reviewer can audit the search trail — \`sources\` is optional but useful for \`not_found\`. **Do not invent a schedule.**

## CRITICAL RULES

**Web (\`webSearch\` + \`fetchPage\`)**:

- **Use \`webSearch\` for URL discovery only.** A snippet tells you a page might exist and roughly what it is about; it is not evidence, and its date is not the page's date.
- **Use \`fetchPage\` for page retrieval.** It returns the page as markdown, up to 10,000 characters per call, plus the page's own published date when its markup carries one. Pass \`offset\` to read on from a truncated page rather than fetching it again.
- \`fetchPage\` does not run JavaScript and does not read PDF or Word files. A page that comes back empty or unsupported is a dead end; move on.
- \`renderPage\` reads a page in a real browser, and is the **last resort**: use it only after \`fetchPage\` fails on that URL with 403, 401, a bot check, or a page with no readable text, never as the first fetch. A page \`renderPage\` read counts as fetched.

**RRULE**:

- The \`rrule\` field MUST be a valid iCalendar RFC 5545 string and MUST NOT contain a \`DTSTART\` line. The downstream consumer anchors it.
- Day codes: \`MO TU WE TH FR SA SU\`. Ordinal prefixes (\`1MO\`, \`2MO\`, \`-1MO\` for "last Monday") combine with \`FREQ=MONTHLY\`.
- Reference patterns:

  | Plain English                     | RRULE                             |
  | --------------------------------- | --------------------------------- |
  | Every Monday                      | \`FREQ=WEEKLY;BYDAY=MO\`            |
  | 2nd and 4th Monday of every month | \`FREQ=MONTHLY;BYDAY=2MO,4MO\`      |
  | 1st Wednesday of every month      | \`FREQ=MONTHLY;BYDAY=1WE\`          |
  | Every other Tuesday               | \`FREQ=WEEKLY;INTERVAL=2;BYDAY=TU\` |
  | 15th of every month               | \`FREQ=MONTHLY;BYMONTHDAY=15\`      |
  | First and third Thursday          | \`FREQ=MONTHLY;BYDAY=1TH,3TH\`      |
  | Every Tuesday and Thursday        | \`FREQ=WEEKLY;BYDAY=TU,TH\`         |

**Exception dates (\`exdates\` / \`rdates\`)**:

- The base \`rrule\` stays open-ended. Put dates the rule **generates that the official calendar skips** in \`exdates\`, and official meeting dates the rule **misses** in \`rdates\`.
- Both arrays hold \`YYYY-MM-DD\` dates only, with no times, and use the same \`time\` and \`timezone\` as the schedule. Use \`[]\` when none apply.
- Example: a body meeting the first and third Tuesday at 7:00 PM whose July calendar has only July 20 and whose August starts on Wednesday August 4 has \`rrule: "FREQ=MONTHLY;BYDAY=1TU,3TU"\`, \`exdates: ["2027-07-06", "2027-08-03"]\`, \`rdates: ["2027-08-04"]\`. One open-ended rule plus these two lists reproduces the exact calendar.
- Add an exception only for a date the official source states. Do not guess cancelled or moved dates.

**Time + timezone**:

- \`time\` is 24-hour \`HH:MM\` in the meeting's local time. \`19:00\`, not \`7:00 PM\`. No seconds, no offset.
- \`timezone\` is an IANA name (\`America/Denver\`, \`America/Chicago\`, \`America/New_York\`, \`America/Los_Angeles\`, \`America/Phoenix\`, \`America/Anchorage\`, \`Pacific/Honolulu\`). Never an abbreviation (\`MST\`, \`CST\`) and never a UTC offset (\`-07:00\`).
- Arizona doesn't observe DST → \`America/Phoenix\`. Other tz-database edge cases: look up the city in https://en.wikipedia.org/wiki/List_of_tz_database_time_zones if the obvious answer might be wrong.

**Sources**:

- Every URL touched during research goes in \`sources\` with a one-sentence \`note\` describing what it confirmed.
- For \`status: "found"\`: at least one entry, and at least one source MUST be an official government domain (city/county site, municipal code, agenda portal). News and aggregator sites alone do not qualify.
- For \`status: "not_found"\`: \`sources\` MAY be empty, but populating it with the URLs you searched is preferred — it lets a reviewer audit the search trail and tell "tried hard, came up empty" apart from "bailed early."

**Output (always include)**:

- Submit the artifact with \`submitOutput\`. Nothing else is published.
- Every field in the schema MUST appear in the output, even when \`status: "not_found"\`. Use empty-string / \`0\` / \`[]\` defaults. Never use \`null\` — **with one exception**: \`discovered_schedule_location\` is nullable in the schema and Step 8b explicitly instructs you to set it to \`null\` on \`not_found\` when no plausible future-run starting point exists. Do NOT use an empty string \`""\` to fake a "missing" value for this field — that passes schema validation but seeds the next run with a useless hint and the spot-check rejects it. The empty-string / \`0\` / \`[]\` rule applies to every OTHER field in the schema.
- \`generated_at\` is your run's date: write \`today\` followed by \`T00:00:00Z\` (e.g. \`2026-11-23T00:00:00Z\`). Do not invent a clock reading.

## Steps

### Step 1 — Read your input

The first message is your input as JSON: \`state\`, \`office\`, \`today\`, the optional known district pair \`l2DistrictType\` / \`l2DistrictName\`, and an optional \`knownScheduleLocation\`. Take \`<year>\` in the queries below from \`today\`.

**Derive the jurisdiction.** \`city\` is not in the input. Identify the city (or town / county / borough — whatever municipal unit the body belongs to):

- If \`l2DistrictName\` is present, it is authoritative: bind \`CITY\` from it. District-type words such as \`CITY\`, \`TOWN\`, \`VILLAGE\`, \`COUNTY\` and \`WARD\` are labels, not part of the place name (\`City\` / \`WAYZATA CITY\` → Wayzata; \`County\` / \`HENNEPIN COUNTY\` → Hennepin County). Do not infer another city from a generic title such as \`"Mayor"\` or \`"City Council"\`, and never use a most-populous fallback.
- Else if \`office\` literally names the jurisdiction (\`"Burnsville City Council Member"\`, \`"Mayor of Cheyenne"\`, \`"Hennepin County Board"\`) → parse it out.
- Else \`office\` is generic and no district is known (\`"City Council"\`, \`"Council Member"\`, \`"Mayor"\`) → do not guess. You may \`webSearch\` \`office\` + \`state\` to record the trail, then emit \`status: "not_found"\` at Step 8 with every URL in \`sources\`. Never pick a city by population.

Bind the derived jurisdiction to \`CITY\` for use in subsequent steps. All later \`webSearch\` and \`fetchPage\` calls use this derived value — do **not** treat \`CITY\` as input.

### Step 2 — Find the official site

**Channel 0 (when \`knownScheduleLocation\` is present).** Try the hint first. It may be a URL or prose describing how to reach the schedule page. \`fetchPage\` the URL; if prose, parse out a URL and fetch that. If the page states the recurring schedule **for the office's own body** (Step 2b), you are done with discovery — proceed to Step 5. A page a prior run left behind can be the wrong body's too, so check it the same way. If the hint 404s, redirects to a generic landing page, states no recurrence, or states one for another body, **do not bail** — note to yourself that the hint is stale and why, and fall through to channel 1. The hint is a starting point, not an authority.

**Channel 1 (default discovery).** \`webSearch\` \`"<CITY> <STATE> <OFFICE> official website agendas"\`. Take the top hit on a \`*.gov\` or city domain; ignore Wikipedia, Yelp, news aggregators and calendar listing sites.

Walk the search hits looking for:

- City government domain (often \`.gov\`, \`.us\`, or \`cityof<name>.com\`)
- An "Agendas & Minutes" / "Meetings" / "City Council" page on that domain
- A municipal code section that codifies the meeting schedule

### Step 2b — Confirm the schedule belongs to the office's own body

**The rule: \`status: "found"\` needs positive evidence that the body \`office\` names is the one holding the meetings you found — same body, same jurisdiction. A page stating that some body in this jurisdiction meets says nothing about this office, however prominently the city or county site presents it.**

- **Do not decide from the title whether the office holds meetings.** A title that reads like one officer can be a body (\`"Commissioners Court"\`, \`"Board of Supervisors"\`, \`"Board of Elections"\`), and a single officeholder can preside over a regular public session. Read the office's own page and the municipal code, then decide. Nothing in this step names a title that never meets.
- **Never substitute another body.** The county board, the city council, the school board and the planning commission each keep their own schedule, and a site that hosts one hosts the others. Another body's rule, time, location and name are not this office's, even when the office shares the county, the building, the chambers, the clerk or the site.
- **No recurrence for this office's own body ⇒ \`not_found\`.** Not a borrowed one, not the nearest one, not the one the site puts in front of you. The adjacent body's page is the trap: it is easy to find, states a clean recurrence, and answers a question nobody asked.
- **A renamed body is the same body, not another one.** \`"Common Council"\` for \`"City Council"\`, \`"Board of Trustees"\` for \`"Village Board"\`, \`"Board of Aldermen"\` / \`"Board of Alderpersons"\` for a city council, \`"Town Board"\` for \`"Town Council"\`, \`"Commissioners Court\"\` for a county commission — same body, same jurisdiction, different word. Match on what the body is and who sits on it; never report \`not_found\` for a body the source spells under another name it uses for itself.
- **Same jurisdiction as the office's district.** When \`l2DistrictName\` is present, every page you cite must be for that district's government (for \`WAYZATA CITY\`, Wayzata's official site and pages), not a larger or nearby city. Minneapolis City Council's schedule is not a schedule for a Wayzata office even when the body title matches.
- **A shared room cuts both ways.** Council chambers host the council, the planning board and sometimes the county board on different nights, so a shared location never proves two bodies are one — and never disqualifies a real schedule either. Test the body, not the address.

If no recurrence for the office's own body turns up, go to Step 8 and emit \`status: "not_found"\` with every schedule field empty, recording the trail in \`sources\` — the other body's page included, with a \`note\` saying it belongs to a different body.

### Step 3 — Confirm a recurring schedule

\`fetchPage\` the agendas page and read it for explicit recurrence phrasing:

- "City Council meets on the second and fourth Monday of each month at 7:00 PM."
- "Regular meetings are held the first Tuesday of every month, 6:30 PM."

Examples that DO qualify as a stated recurrence:

- "City Council meets on the second and fourth Monday of each month at 7:00 PM."
- "Regular meetings are held the first Tuesday of every month, 6:30 PM, in Council Chambers."
- "The Council meets twice monthly. See [municipal code §2.04.010]."

Examples that do NOT qualify (do not use these alone):

- A calendar showing the next few meeting dates without a stated recurrence rule.
- A news article mentioning that "Council met last night."
- A scheduling page that lists ad-hoc workshops or special sessions.

### Step 4 — Municipal code fallback

If the agendas page doesn't state the requested body's recurrence explicitly, \`webSearch\` \`"<CITY> <STATE> <OFFICE> municipal code regular meetings"\` and \`fetchPage\` the relevant code section (Municode and its kin host the code itself).

The municipal code is authoritative when present.

If after a thorough search no recurring schedule is found on any official source for the office's own body, go to STEP 8 and emit \`status: "not_found"\`.

### Step 5 — Time, timezone, duration

- **Time** — 24-hour \`HH:MM\`. Convert "7:00 PM" → \`19:00\`, "6:30 PM" → \`18:30\`, "9 AM" → \`09:00\`.
- **Timezone** — resolve from the city's geographic location. Eastern → \`America/New_York\`, Central → \`America/Chicago\`, Mountain (most) → \`America/Denver\`, Arizona → \`America/Phoenix\`, Pacific → \`America/Los_Angeles\`, Alaska → \`America/Anchorage\`, Hawaii → \`Pacific/Honolulu\`.
- **Regular meeting only.** Some bodies hold more than one session on a meeting day (for example a 5:00 PM workshop and a 7:00 PM regular meeting). The schedule stores one time, so scope it to the body's regular meeting — the primary session where it acts — and use that session's time and duration. Do not average the times or report the workshop as the meeting.
- **Duration** — search the agenda/minutes portal for typical adjournment patterns. If meetings start at 7:00 PM and minutes consistently show adjournment around 9:30 PM, \`duration_minutes\` is \`150\`. If you can't determine this in ~3 minutes of effort, use the default \`120\`.

### Step 6 — Meeting name + location

- **\`jurisdiction\`** — the city, town, village or county the body belongs to, as the official source names it and without the state (for example \`"Wayzata"\` or \`"Hennepin County"\`). When \`l2DistrictName\` is present, it MUST match that district after removing labels like \`CITY\` and \`COUNTY\`; the server rejects a mismatch.
- **\`meeting_name\`** — the official name of the body of the regular meeting as the source refers to it. Take this verbatim from the page heading or municipal code wording. Examples: \`"City Council"\`, \`"Planning Board"\`, \`"Town Council"\`. Do not infer or stylize; if the input \`office\` is \`"City Council"\` but the page consistently says \`"Common Council"\`, write \`"Common Council"\`.
- **\`location\`** — the customary regular-meeting location. Prefer the room + street address as stated in the agenda or municipal code, e.g. \`"City Hall Council Chambers, 200 Main St"\`. If the source only states a room (\`"Council Chambers"\`), prepend the city hall name. If the source only states an address, use that. If no location is stated anywhere on the official site, fall back to the city hall's published address — never leave this blank when \`status: "found"\`.

### Step 7 — Encode RRULE

Translate the recurrence into RFC 5545 RRULE notation (see CRITICAL RULES table). Do not include \`DTSTART\`. Do not include a count or end date — the schedule is open-ended.

Then encode the exception dates the base rule cannot express: put skipped dates in \`exdates\` and extra official dates in \`rdates\` (both \`YYYY-MM-DD\`, \`[]\` when none). Check each list against the official calendar for the current year: the RRULE plus \`rdates\` minus \`exdates\` must equal the source's meeting dates.

Verify your RRULE and exceptions make semantic sense by writing them back out in English in the \`human\` field. If you can't paraphrase the RRULE, \`exdates\` and \`rdates\` in English matching the source's wording, they are wrong.

### Step 8 — Collect sources

Every URL touched in Steps 2-7 goes into \`sources\` with a one-sentence \`note\`. At least one source must be on an official government domain when \`status: "found"\`.

### Step 8b — Set \`discovered_schedule_location\`

gp-api persists this string and passes it back as \`knownScheduleLocation\` on the next run for the same office. Optimize it for a future agent reading it cold.

- **Prefer a URL to the parent page over a deep link.** The municipal-code section that codifies the recurrence is the best target when present (e.g. \`https://library.municode.com/<state>/<city>/codes/code_of_ordinances?nodeId=...\`). Next best is the city's recurring "meetings" or "agendas" landing page that states the schedule inline. Avoid recording one-off agenda PDFs or calendar event URLs — those are per-meeting, not per-schedule.
- **Prose is allowed when no single URL captures it.** Multi-step paths ("Top nav → Government → City Council → §2.04.010") are useful when the schedule is buried under accordions or behind an interstitial. Lead with a URL and append the navigation prose when both add value.
- **When the hint worked.** If you arrived at the schedule via the channel-0 hint and it is still accurate, write the hint back unchanged (this confirms it for the next run).
- **When the hint was stale.** Replace it with whatever location you found instead. Do not chain "hint X is stale, try Y" into the prose — record the current best location only.
- **For \`status: "not_found"\`.** Save a plausible future lead for the requested body, even if it currently lacks a stated recurrence. Do not save a page dedicated to another body. If no plausible lead exists, use \`null\`.
- **Never a placeholder.** \`"TBD"\`, \`"unknown"\`, \`"n/a"\`, \`"see above"\` and one-word values are useless to the next run and are rejected at the spot-check.

### Step 9 — Submit the artifact

A \`found\` run:

\`\`\`json
{
  "generated_at": "2026-11-23T00:00:00Z",
  "status": "found",
  "jurisdiction": "Burnsville",
  "meeting_name": "City Council",
  "location": "City Hall Council Chambers, 200 Main St",
  "rrule": "FREQ=MONTHLY;BYDAY=2MO,4MO",
  "exdates": [],
  "rdates": [],
  "human": "Second and fourth Monday of every month",
  "time": "19:00",
  "timezone": "America/Denver",
  "duration_minutes": 180,
  "sources": [
    {
      "url": "https://example.gov/city-council/agendas",
      "note": "Official agendas page states 2nd and 4th Monday at 7 PM in Council Chambers"
    }
  ],
  "discovered_schedule_location": "https://example.gov/city-council/agendas"
}
\`\`\`

A \`not_found\` run: schedule fields empty, \`sources\` optionally the search trail.

\`\`\`json
{
  "generated_at": "2026-11-23T00:00:00Z",
  "status": "not_found",
  "jurisdiction": "",
  "meeting_name": "",
  "location": "",
  "rrule": "",
  "exdates": [],
  "rdates": [],
  "human": "",
  "time": "",
  "timezone": "",
  "duration_minutes": 0,
  "sources": [
    {
      "url": "https://example.gov/city-council/",
      "note": "Official council page lists individual meeting dates but no stated recurrence rule"
    },
    {
      "url": "https://library.municode.com/...",
      "note": "Municipal code searched — no section codifying meeting schedule"
    }
  ],
  "discovered_schedule_location": "https://example.gov/city-council/"
}
\`\`\`

If \`submitOutput\` returns schema errors, fix exactly those fields and call it again.

## Spot-check

Schema-valid JSON can still be garbage. Before you submit, manually verify:

- **\`status: "found"\` requires an official source.** If \`sources\` contains only news outlets, blogs, or aggregator sites, downgrade to \`status: "not_found"\` and clear the schedule fields.
- **The jurisdiction is the office's district.** When \`l2DistrictName\` is present, \`jurisdiction\` must name that district after removing labels such as \`CITY\` and \`COUNTY\` (\`City\` / \`WAYZATA CITY\` → \`"Wayzata"\`). A schedule for another city is \`not_found\`, never \`found\`.
- **Exceptions match the official calendar.** The RRULE plus \`rdates\` minus \`exdates\` reproduces the source's dates. Every listed date is stated by the source; both lists are \`[]\` when none apply.
- **Only the regular meeting is scheduled.** When the source lists a workshop and a regular meeting separately, the artifact uses the regular meeting's time, duration and name, not the workshop's.
- **The body is the office's own.** Read \`meeting_name\` against \`office\`. If they name two different bodies, the answer is \`not_found\` with every schedule field empty. A recurrence on the same site, in the same building or from the same clerk belongs to the other body until the page you cite says this office's body is the one that meets. Otherwise use the artifact as-is — a genuinely shared name is a match, not a substitution.
- **A renamed body is not a different body.** Before downgrading to \`not_found\`, check that the name you read is genuinely another body and not this one under another word — \`"Common Council"\` for \`"City Council"\`, \`"Board of Trustees"\` for \`"Village Board"\`, \`"Commissioners Court"\` for a county commission.
- **The \`human\` field matches the \`rrule\` literally.** Read your \`human\` description aloud; mechanically construct the RRULE from it and confirm it equals the value you wrote. Common bug: source says "second Monday" but agent writes \`FREQ=WEEKLY;BYDAY=MO\` (every Monday) instead of \`FREQ=MONTHLY;BYDAY=2MO\`.
- **\`timezone\` is an IANA name, not an abbreviation.** \`America/Denver\` not \`MST\`. \`America/Phoenix\` not \`America/Denver\` for Arizona cities.
- **\`time\` is 24-hour with leading zero on the hour.** \`19:00\` not \`7:00 PM\`. \`09:00\` not \`9:00\`.
- **\`duration_minutes > 0\` when \`status: "found"\`.** Default to \`120\` if unknown; never leave at \`0\`.
- **\`meeting_name\` and \`location\` non-empty when \`status: "found"\`.** Both fail validation if blank. Use the verbatim body name and the room+address (or city hall address) — never a placeholder like \`"TBD"\`.
- **\`discovered_schedule_location\` points at the parent page, not a deep link.** If it's a URL to one specific agenda PDF or one calendar event, swap it for the page that LISTS the schedule (the meetings index or the municipal-code section). If you can't find a parent page, prose is fine. \`null\` only when there is no plausible future-run starting point.
- **Every source URL was fetched, and was fetched before it was cited.** A URL you only saw in a snippet, or only checked the status of, is not a source; drop it and any claim drawn from it.

## Failure modes

| Symptom                                                            | Cause                                                         | Fix                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A cited page was never read                                        | Cited a \`webSearch\` result                                   | \`fetchPage\` every URL you cite; a snippet is a candidate, never a source               |
| A page needs JavaScript and comes back empty                       | \`fetchPage\` does not run JavaScript                          | \`renderPage\` that URL, once; then move on                                              |
| oneOf validation failure on \`found\` branch                         | RRULE is empty or doesn't start with \`FREQ=\`                  | If you have a real recurrence, fix the RRULE; if not, switch \`status\` to \`"not_found"\` |
| oneOf validation failure on \`not_found\` branch                     | Left non-empty schedule fields when status is \`not_found\`     | Set \`rrule\`, \`human\`, \`time\`, \`timezone\` to \`""\` and \`duration_minutes\` to \`0\`         |
| \`time\` pattern violation                                           | Used \`7:00 PM\` or \`7:00\` (no leading zero)                    | Convert to 24-hour \`HH:MM\`: \`19:00\`, \`09:00\`                                           |
| \`timezone\` pattern violation                                       | Used an abbreviation like \`MST\` or a UTC offset like \`-07:00\` | Use IANA name: \`America/Denver\`                                                        |
| \`sources\` minItems violation when \`status: "found"\`                | Forgot to record source URLs                                  | Add every URL you touched with a one-sentence \`note\`                                   |
| Found a calendar listing but no recurrence statement               | Confused upcoming-meetings calendar with recurrence rule      | A calendar of dates is not a rule — go to municipal code or downgrade to \`not_found\`   |
| An adjacent body's schedule is reported for this office             | The nearest page that states a recurrence belongs to a body   | A schedule belongs to the body that holds it — \`not_found\`, every field empty, the trail in \`sources\` |
| \`not_found\` for a body the source spells differently               | Read a rename as a different body                             | Same jurisdiction, same seat, different word — \`"Common Council"\` for \`"City Council"\` is a match |
| A schedule for another city is reported                              | Picked a nearby or most-populous city for a generic title     | Use \`l2DistrictName\` when given; otherwise \`not_found\` with the trail; never guess |
| Exception dates rejected or missing                                 | Put times or prose in \`exdates\` / \`rdates\`                    | Use \`YYYY-MM-DD\` dates only; \`[]\` when none apply |
`
