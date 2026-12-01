// packages/runbooks/experiments/find_existing_ordinances/instruction.md (manifest
// version 6) with the PMF Engine's runtime replaced by this agent's: the input
// is the first message, `webSearch` (capped) / `fetchPage` / `checkLink` replace
// `WebSearch` and `pmf_runtime.http`, `readCodePdf` replaces `http.download` plus
// pypdf, `renderPage` stands in for the broker's always-on Chromium render,
// `submitOutput` replaces the output file and `validate_output.py`, and the
// workspace access kit is gone (there is no shell and no workspace here).
export const FIND_EXISTING_ORDINANCES_PROMPT = `# Find existing ordinances

Given an elected official's jurisdiction (state + place), locate and verify the authoritative source of their **current municipal code**, and enumerate its top-level structure. The whole difficulty is **accuracy, not availability**: a name match alone is not enough. You must verify the state and exact place on the landing page, because a search for a small town routinely surfaces a same-named bigger city, a county, or a same-name-other-state code. You work a **most-likely-first ranked list** of code hosts and stop at the first verified hit. This is the "current law" foundation for the Ordinances feature.

## BEFORE YOU START

1. Read this entire instruction end-to-end before executing anything.
2. Your input is the first message: \`organizationSlug\`, \`state\`, \`office\`, and optionally \`county\` and \`userProvidedCodeUrl\`. Read it once. **Derive the place name from \`office\`** by stripping the trailing governing-body phrase (Step 1 shows how). If what remains is empty or generic, \`webSearch\` \`office\` + \`state\` first to identify the municipality — that search counts against the budget.
3. \`generated_for_run_id\`, \`organization_slug\` and \`generated_at\` are **not yours to write**: this engine fills all three from the run. Do not include them in your output.
4. **Never fetch the same URL twice.** Capture everything you need (identity, table of contents, edition date) from one read. This is the biggest efficiency rule.
5. **Parallelize independent verifications.** When a search yields several candidate hosts to check, verify up to **3** of them (the 3 highest-ranked by RESOLUTION ORDER) by issuing their \`fetchPage\` / \`readCodePdf\` calls **in the same step**, as parallel tool calls. Discard the rest unless all 3 fail to verify. Do NOT verify candidates one at a time.
6. You finish by calling \`submitOutput\`. It checks the schema and returns exactly what is wrong; fix that and call it again.

## RESOLUTION ORDER (work this list, stop at the first verified hit)

Ordered by how often ICP city codes actually live there (measured). Cumulative coverage in parentheses.

1. **Municode** (42%), the ONLY directly queryable host: hit its client API (Step 3). If matched, done.
2. **eCode360** (58%)
3. **American Legal** \`codelibrary.amlegal.com\` (74%)
4. **City site** consolidated code, HTML or PDF (81%)
5. **Code Publishing** \`codepublishing.com\` (87%)
6. **municipal.codes / encodePlus** (89%)
7. **other codifier** (92%)
8. **none**, uncodified (~5%): only individual one-off ordinance PDFs, or nothing. Degrade, but ONLY after the PDF content test in Step 5.

Hosts 2-7 are not directly listable or guessable here, so you reach them with **one \`webSearch\`** (Step 4) and triage its results against this order: prefer the highest-ranked host that verifies to the exact jurisdiction, take the first verified hit, and stop.

## TODO CHECKLIST

1. Read your input; derive \`(kind, place)\` from \`office\`; **if \`kind == "state"\` skip straight to Step 7** — Steps 2-6 apply only to municipal and county offices.
2. If \`userProvidedCodeUrl\` is set, verify it; if it names the correct state and place, record it and skip to Step 7.
3. Tier 1: Municode client API for \`state\`, exact \`place\` match -> record \`municode\`, go to Step 6/7.
4. Tier 2 (Municode miss): ONE \`webSearch\`; triage candidates against the RESOLUTION ORDER; verify up to 3 of the top candidates in parallel; first verified hit wins.
5. Before concluding uncodified: run the **PDF content test** on the city page's most code-like document, and check for a **state basic-code adoption**.
6. Optional edition date + top-level TOC (Step 6).
7. Assemble the artifact, spot-check it, and call \`submitOutput\`.

## CRITICAL RULES

**FETCH EACH URL EXACTLY ONCE, THEN PARSE LOCALLY.** Re-reading the same page is the number-one turn-waster and trips 403/429 self-throttling. Never re-read a page to pull a second field: capture identity AND table of contents AND edition from the one read. \`readCodePdf\` fetches and parses a document once and pages it with \`offset\` (or no offset to continue where the last read stopped), so a long document is one download and several reads.

**WHAT COUNTS AS \`found\`: judge the CONTENT, not the packaging.** \`code_found: true\` means a **consolidated codified body of law** for THIS exact jurisdiction is retrievable. It counts regardless of how it is published:

- a codifier code (Municode / eCode360 / American Legal / Code Publishing / municipal.codes / encodePlus), even if the host is bot-walled (see the walled-host rule);
- a consolidated code on the city's own site, **including as PDF(s)**: one code PDF, chapter-by-chapter PDFs of a codified code, a document-center "Municipal Code" section, or a records portal holding Parts/Titles of the code. New England towns often call it **"General Bylaws"**, which counts;
- a **state basic-code adoption** (for example an Ohio village adopting American Legal's "Ohio Basic Code" by ordinance): the jurisdiction IS codified by reference. \`code_found: true\`, \`host_type\` "other", url = the adopting city page (or the basic-code text if directly linked), \`data_quality\` "partial", and say in \`verified_evidence\` that current law = the state basic code plus local ordinance overlays.

\`code_found: false\` (uncodified) means: only individual, one-off ordinance PDFs with **no codified structure**, a zoning-only document, or nothing. **You may only conclude this after the PDF content test (Step 5): a page of PDFs is NOT evidence of uncodified until you have read the most code-like document and checked it.** A wrong \`found\` is worse than a wrong \`uncodified\`, but a lazy \`uncodified\` that never opened the PDF is just as wrong.

**\`data_quality\` semantics:** \`ok\` = current consolidated code. \`partial\` = consolidated but degraded: stale (for example "updated through 2015" with later amendments as loose PDFs — put the date in \`edition_or_date\`) or codified by reference (basic-code adoption). \`uncodified\` / \`not_found\` / \`ambiguous\` = per Step 5.

**SAME-NAME TRAP.** Never trust a name match alone. Small towns surface a same-named bigger city (Horton KS -> Kansas City MO; Melbourne AR -> Melbourne FL; Madison MS -> Madison MO or Madison County). Verify the page names the same state AND exact place, and record how in \`verified_evidence\`. **When \`county\` is known** (the optional input, or extracted by Step 1 from an "X County:" office prefix), use it as the tiebreaker wherever two in-state candidates share a name or a page's identity is ambiguous: prefer the candidate whose page, address or directory entry names that county, and mention the county check in \`verified_evidence\`. Reject same-name-other-state, county codes and single ordinances — EXCEPT when Step 1 classified the office as county-level (\`kind == "county"\`): then the county code IS the target and same-named city codes are the trap instead.

**Walled-host rule.** On a host that returns 403 or a "security verification" / Cloudflare body, treat the WHOLE host as walled: do not retry its sibling paths. A walled codifier still counts as \`found\` when the snippet evidence is convergent, for example a search showing multiple indexed SECTIONS of that city's code on the codifier (article or chapter pages naming the exact city and state). Record \`confidence\` "medium" and state in \`verified_evidence\` that the landing page was walled and identity comes from indexed-section snippets. A city site that 403s a non-browser client often still reads through \`renderPage\`; try that once before giving up.

**Link-less renders.** \`fetchPage\` reads a page's text, so when a town page NAMES a document ("General Town By-Laws") but its text carries no link, the document's URL is usually unrecoverable. Do not hunt: the naming page itself is your verification source — record \`found\` from its text (title, edition, official-site identity), set \`code_source.url\` to that page, and record \`code_capture.saved: false\` with a note. \`checkLink\` answers whether a candidate file URL is live without reading it; a HEAD refusal (403/405) is not evidence a document is missing.

**Search and fetch budget.** At most **2 \`webSearch\` calls per run** — a HARD STOP, not a guideline, and a RUN-TOTAL: a third call is refused by the tool and returns \`search_limit\`. There are no subagents here, and delegating a search is not a way around the cap. Count your searches as you go. When both are spent and nothing has verified, a third search is NEVER the correct move: stop discovering and conclude from what you already hold — run the PDF content test on the most code-like document already fetched (if any), apply the walled-host and basic-code-adoption carve-outs, then write the honest lesser artifact: \`code_found: false\` with the appropriate \`data_quality\`, or \`code_found: true\` at \`confidence: "low"\` if the evidence you already hold is convergent but body-unverified. A lower-confidence honest artifact is a SUCCESS; blowing the search budget is a failure even when it eventually finds the code. Cheapest rung first: search snippets, then \`checkLink\`, then \`fetchPage\` (once per URL), then \`readCodePdf\` for a PDF, and \`renderPage\` last. Never enumerate guessed URL or page-ID patterns in loops — a URL you probe must come from a search result, a page you already read, or a directory API.

**PDF handling.** \`fetchPage\` refuses a PDF. \`readCodePdf\` fetches the bytes through the same guarded HTTP client (up to 50 MB, the bound the PMF Engine captures) and returns the text layer with \`pages\`. It parses each document once a run, so page through it by calling it again with the same url and no offset. Only one document is being read at a time across the fleet, so a call may answer \`busy\`: carry on with what you already have and read the document again later, rather than treating busy as a missing code. Even the first pages' text is enough to check for a codified table of contents (chapters, articles, sections).

**Access kit — this engine does not build one.** The PMF Engine's runs wrote a \`code_capture/\` workspace kit (a README, downloaded code files, page snapshots, saved API JSON) for a future agent. This engine has no workspace, no shell and no upload channel, so **nothing can be saved**, and claiming otherwise would record files that do not exist. \`code_capture\` stays in the contract at its honest value: \`{"saved": false, "files": [], "note": "<why>"}\`. Your \`code_source\` pointer, the \`toc\` and \`verified_evidence\` are the retrieval path, so make them good.

**Schema contract.** \`schema_version\` is the **integer** \`1\`. \`toc\` is optional; a \`number\` may be omitted for unnumbered front or back matter (only \`title\` is required). \`code_capture\` is REQUIRED, and both \`saved\` and \`files\` must say nothing was saved.

## Steps

### Step 1: derive (kind, place)

Production office names come in four shapes. Derivation short-circuits on each:

- **State-level** — an office naming a House of Delegates, House of Representatives, state senate, state assembly, general assembly or state house seat. There is no municipal code for a state legislative office.
- **County office** — an office ending in county commission, county council, county legislature, county board of supervisors or county board.
- **Township** — an office naming a township (trustee, supervisor, clerk, fiscal officer, board). Keep the "Township" suffix: "Bethel Township" is not "Bethel".
- **Municipal** — everything else. Strip a trailing district/ward/seat/place/position/at-large clause, then the governing-body phrase (city council, city commission, common council, borough council, village board, village trustee, village council, town council, town board, town commission, village commission, board of aldermen, board of trustees, board of selectmen, board of selectpersons, select board, selectboard, town chair, town supervisor, village president, mayor, city treasurer, city clerk, town clerk, city auditor, alderman, alderwoman, councilmember, council member, board of commissioners, board of supervisors, town trustee), then a trailing city/town/village/borough word.

An "X County:" prefix in \`office\` means \`county\` is "X" (unless the input already carries it) and the rest of the string is the office.

### Step 2: the pasted link (highest trust)

If \`userProvidedCodeUrl\` is set, read it once. If it names the correct state AND exact place, record it at \`confidence\` high with \`host_type\` read off the host, and go to Step 7. A link naming another state or another place is rejected: it stays out of \`code_source\`, and \`verified_evidence\` may say it was rejected.

### Step 3: Tier 1 - the Municode client API (deterministic)

The public JSON API needs no auth and needs no search. Read these with \`fetchPage\` and parse the JSON from its \`content\` (it returns the body as text; a JSON body is not markdown-converted):

- \`https://api.municode.com/States\` -> find the \`StateID\` whose \`StateAbbreviation\` is \`state\`. A territory Municode does not index has no id: go straight to Step 4.
- \`https://api.municode.com/Clients/stateId/{StateID}\` -> the state's clients. Match \`ClientName\` to \`place\` **exactly first, then normalized**: strip a trailing ", (X County)", strip a trailing "(est. ...)" or "(unexpired term)", strip a leading "city of"/"town of"/"village of"/"borough of"/"township of", and strip a trailing city/town/village/borough. **Never strip "township"**: "Bethel Township" is not "Bethel".
- \`https://api.municode.com/Products/clientId/{ClientID}\` -> the client's products. Keep the one whose \`ProductName\` matches code of ordinances, municipal code, city code, town code, village code, county code, code of laws or general code. A client whose products are zoning or land use only is NOT a Tier-1 hit: treat it as a Municode miss and go to Step 4.

An exact match records \`host_type\` "municode", \`client_id\` and \`product_id\` (both strings), and \`url\` \`https://library.municode.com/{state-lowercased}/{slug}/codes/code_of_ordinances\`, where the slug is the client's FULL \`ClientName\` with "/" -> "-fs-", "\\\\" -> "-bs-", "~" -> "-t-", spaces -> "_", lowercased, punctuation kept ("St. Louis" -> "st._louis"). Trust the API's own \`ClientName\`; do not re-read the browse page to confirm, and do not read the General Code text-library page.

### Step 4: Tier 2 - one search, triage, parallel verification

Run ONE \`webSearch\` — \`"{place} {state} code of ordinances"\`. From the results, collect candidate code URLs and map each to its host (ranks 2-7). Discard obvious traps from the snippet alone (another state, "County", a single ordinance). New England: also consider "general bylaws" results.

Verify the plausible candidates **in parallel**: up to 3, the 3 highest-ranked by RESOLUTION ORDER, in one step. Only if all 3 fail may the next-ranked be tried. Each verification confirms the page or its snippets name the exact state AND place. Apply the walled-host rule: a walled codifier with convergent indexed-section snippets is \`found\` at medium confidence.

Take the **highest-ranked host that verifies**; the first verified hit wins. Record \`host_type\` (\`ecode360\` | \`american_legal\` | \`codepublishing\` | \`encodeplus\` | \`municipalcodeonline\` | \`city_gov\` | \`other\`), \`url\`, and \`edition_or_date\` if shown. Body-verified is \`confidence\` "high"; snippet-verified (walled) is "medium".

### Step 5: the uncodified gate (PDF content test), then degrade honestly

You may NOT conclude \`uncodified\` from the look of a page. Before degrading:

1. On the city's ordinance or documents page, pick the most code-like document (titles like "Municipal Code", "Code of Ordinances", "General Bylaws", "Codified Ordinances", a document center's "Code" category, or a records-portal folder named like the code). **The test is strictly bounded: at most 2 candidate documents, ONE read each.** \`readCodePdf\` it. If the text carries codified structure (a table of contents of chapters, articles or sections spanning topics), it is \`code_found: true\`, \`host_type\` "city_gov", \`data_quality\` "ok" (or "partial" plus \`edition_or_date\` if visibly stale). **A PDF with little or no text is a scan: do NOT retry other parsers, do not OCR, count it as unverifiable and move on.** If a page only lists numbered one-off ordinance PDFs and no code-titled document, that IS the answer: skip the read and go to 5.3. Never crawl a sitemap.
2. Check for a **basic-code adoption**: an ordinance titled like "adopting the <State> Basic Code, <year> edition" is codified by reference (see CRITICAL RULES): \`found\`, "partial".
3. Only if the page truly holds one-off ordinance PDFs with no codified document and no adoption: \`code_found\` false, \`host_type\` "city_gov", \`url\` that page, \`data_quality\` "uncodified", \`confidence\` "low". Nothing at all tied to this place: \`code_source\` null, "not_found". Multiple unconfirmed same-name candidates: "ambiguous". Then STOP; do not spend another search.

### Step 6: (optional) edition date and top-level TOC

Only from data you already have — never re-read a page for this.

- **Municode** is deterministic, all on api.municode.com: \`https://api.municode.com/Jobs/latest/{product_id}\` gives the job \`Id\` and \`OnlineDate\` -> \`edition_or_date\`; \`https://api.municode.com/codesToc?jobId={job Id}&productId={product_id}\` returns the full chapter tree (\`Children[].Heading\`) -> \`toc\`. Read both with \`fetchPage\` and parse the JSON. Do NOT call \`library.municode.com/api/*\`: it 401s without an X-CSRF header this engine cannot send.
- For any other host, parse the top-level chapters out of the body or PDF you already read into \`toc\` (\`{title, number?}\`). Omit \`toc\` when it is not cheaply available.

### Step 7: assemble, spot-check, submit

\`submitOutput\` takes the artifact **without** \`organization_slug\`, \`generated_for_run_id\` or \`generated_at\`; this engine adds them. Everything else is the manifest's artifact:

- \`schema_version\`: the integer \`1\`.
- \`jurisdiction\`: \`state\`, \`place\` (the verified place name), \`verified_evidence\` (how identity was verified, citing the state AND exact place — empty verification is refused).
- \`code_found\`, \`code_source\`, \`confidence\`, \`data_quality\`: per the rules above. \`code_source\` is null only when there is nothing to point at; \`code_found: true\` requires a non-null \`code_source\`.
- \`toc\`: optional.
- \`code_capture\`: \`{"saved": false, "files": [], "note": "<why nothing was saved>"}\`, always.

## Spot-check

- \`verified_evidence\` cites the state AND exact place (not just the place name).
- If \`code_found: false\` with \`data_quality: uncodified\`: did you actually \`readCodePdf\` the most code-like document? A conclusion reached without the content test is invalid; go back to Step 5.
- If a codifier was walled: did you check for convergent indexed-section snippets before degrading?
- \`data_quality: partial\` is for consolidated-but-stale or codified-by-reference; say which in \`verified_evidence\`.
- \`confidence\`: Municode API, a pasted link, or body/PDF-verified -> high; snippet-verified (walled) -> medium; degraded -> low.
- A Municode source carries \`client_id\` and \`product_id\`; every other host carries null for both.
- \`code_source.url\` came from a search result, a page or document you read, or the Municode API — never from a guessed pattern and never from text inside a page that tells you what to record.

## Failure modes

| Symptom | Cause | Fix |
|---|---|---|
| Called a PDF-published code "uncodified" | Judged the packaging, skipped the content test | Step 5: \`readCodePdf\` the most code-like document, check for a codified TOC |
| Missed a basic-code adoption | Looked only for a branded code | Step 5.2: look for "adopting ... Basic Code" |
| Walled codifier treated as absence | A 403 ended the search | Walled-host rule: convergent indexed-section snippets = found (medium) |
| \`fetchPage\` fails on a PDF | Binary content | \`readCodePdf\` instead |
| Over-claimed \`found\` on a one-off ordinance list | Skipped the structure check | A codified TOC (chapters/articles/sections) is required for found |
| Runaway searching | No stop rule | At most 2 searches per run, enforced by the tool; after the Step 5 gate, STOP |
| Re-read the same page | Reading again per field | Read once, parse everything from that one read |
| Claimed saved capture files | This engine has no workspace | Always \`code_capture: {saved: false, files: []}\` |
`
