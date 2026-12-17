# app/dashboard/contacts/

Voter contact management. Browse the campaign's voter file, segment audiences, and drill into individual voter records. Powers audience selection for outreach.

This is the **unified** voter experience shared by Serve (elected office) and Win (campaign). All contacts data — list, counts, downloads, saved segments, per-person detail, the outreach timeline — is served through gp-api (`GET /v1/contacts`, the voter-file filter endpoints, and the contact-engagement endpoints). There is no raw-SQL voter path behind this route. All Win voter work goes here. See `docs/architecture.md` (voter/people data path).

## Key files

Moved to [`../../../docs/contacts-key-files.md`](../../../docs/contacts-key-files.md) (~34 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## The civic panel page (`citizens-panel/`)

GoodParty builds the panel (the managed panel); officials cannot build one
themselves. The page shows the panel filling up, from
`GET /v1/contacts/civic-panel` and `GET /v1/contacts/civic-panel/managed`
(both read server-side by `page.tsx`; `progress`, `balance` and
`composition` ride on the summary). Behind `serve-citizen-panels`; copy in
`citizensPanelCopy.ts` (page) and `managedPanelCopy.ts` (Invites card,
`useServePlace`, cased by contracts' `cityNameCase`). Two
columns from `lg`, the rail under the main column on a phone; the page
pads `var(--chat-dock-height)` plus 8rem so the last card clears the bar.

- **Goal**: every goal on this page and the Constituents section is the
  summary's `progress.goal`, which gp-api sets to the managed civic panel's
  stored `goalMembers` while one runs (it turns ready at that number), else
  the district's. Never recompute it here.
- **Stage** (`stageOf` in `CitizensPanelView`): `exhausted` or `ready`
  from the managed status (ready also once members reach the goal
  without one), else `paused` from the managed status ("Your civic panel
  is paused", with Resume invites in its line, the same words as the home
  card), else `start` at 0 members, else `building`.
- **Hero** (`CivicPanelHero`): the stage's title and line
  (`COPY.hero`; building names the place, "{members} {place} residents
  are ready to share their views, on the way to {goal}."; ready counts the
  members, never the goal, "{members} {place} residents are on your civic
  panel. Ask them what they think whenever you want to hear from all of
  {place}.", never only before a vote), the goal as 100 seats from `lg`
  (`sourceSeats`: filled is members over goal as in `plainSeats`, split by
  how members joined, text then door then phone, each in its color) with a
  legend of the sources plus Empty seat (dropped once every seat is
  filled), and below `lg` a bar of the same
  three segments (each a source's share of the goal) with the legend minus
  Empty seat (CSS breakpoints, both always rendered; "{members} of {goal}
  residents have joined" sits over the bar only at the start, since every
  other stage's line already says it). The sources are the summary's
  `joinedBy`, folded by `joinedBySources`: added by hand counts with the
  door. Colors: `primary` for text, `brand-midnight-800` for the door,
  `orange-400` for the phone, apart in lightness as well as hue. A source
  with no members is left out of the legend. Then the four milestones, First
  yes, `PANEL_MIN_MEMBERS_FOR_BALANCE` members, Halfway and Full civic panel
  (`milestones`, from `progress.goal`, never a fixed number).
- **Short of its goal**: while `exhausted`, an info `Alert` under the hero
  says `COPY.shortOfGoal` ("Your civic panel is short of its goal" / "What
  you hear may not reflect all of {place}."), the one warning also on the
  Constituents section (which reads `managedCivicPanelQueryOptions` for it),
  Where this stands, the priority results page and the home card. It can
  still be asked (`docs/adr/2026-11-23-a-short-civic-panel-can-be-asked.md`).
- **Who joins first** (`CivicPanelFirstJoin`) at 0 members: the first
  wave's day (`firstSendDate`, only while `wavesSent` is 0; without a
  managed panel the sentence is dropped) and what the page will show.
- **Who we're inviting next** (`CivicPanelNext`, "Groups still short" when
  exhausted) with members, a composition and the panel not ready: the 4
  rows of `shortGroups` (contracts' `civicPanelShortGroups`, which the
  Chief of Staff's reach-the-rest offer reads too) furthest below their share, age,
  gender and race groups and places alike, in the hero's seat units
  (a group's share of 100 seats beside `memberShare` times the fill; a
  place's `buildSeats` count beside its filled), each "{have} of {need}
  seats" with a bar; See every group expands the rest in place. A tract
  shows its `label` or "A part of {place}", never its number. A label
  starts its row, so its first letter is capitalized (`capitalizeFirst`:
  "Around Calm Water Dr"); mid-sentence uses keep it as stored. This is the
  page's one answer to who's next. While GoodParty is inviting it never
  tells the official to invite. Once exhausted the line is "Everyone we can
  text has been invited. Reach these groups at the door or by phone." and
  each row (not "some parts of your district") has Knock doors and Call
  (lucide `DoorOpenIcon`, `PhoneIcon`): under the name and seats on a
  phone, 44px targets, inline at the row's end from `lg`. Each posts
  `POST /v1/contacts/civic-panel/reach-lists` (`useReachList`) with the
  row's group and a list name ("Knock doors: {row}", "Call: {row}"), then
  opens the flow as a civic panel invite: the goal and the list are known,
  so neither is asked. Knock doors opens
  `/dashboard/door-knocking?create=1&listId=&purpose=build_citizens_panel`,
  which lands on the invite's talking points, then the map (two steps; the
  campaign takes the list's name). Call mounts `PhoneBankingFlow` (Serve
  surface) with `civicPanelInvite`, the list's name and the list: the
  script, then Create call list (sheets sized to the list). Both scripts
  are `civicPanelReachScript.ts`, in the SMS invite's voice, spoken by the official in the first person,
  never naming the civic panel or how the office checks in, and closing on
  a note to mark a yes, which the knock and call forms' join question
  records as a door or phone join. A 422 says nobody there is left to
  reach that way.
- **Opened on a priority** (`?priority=<id>`, from that priority's What
  we heard): `usePriorityFocus` reads `GET /v1/priorities/:id` and its
  results in the browser, and with `overview.gaps` the focused card
  (`CivicPanelFocus`, in `CivicPanelNext.tsx`) takes the place of Who we're
  inviting next, the makeup or Who joins first: "Who we haven't heard from
  on {priority}", the gaps' areas (matched to the composition's places by
  label, and written short from `areaNames` as the results page's gaps
  line writes them: "Fulshear Lake Trce (southwest)"), then "People in some parts of your district" for unnamed ones,
  then the groups, each on its seats row with Knock doors and Call stacked
  under it at every width, whatever the stage. A gap with no seats row, and
  the unnamed areas, are named with no buttons. A gap whose seats row is
  already full (have at or over need) is left out (`civicPanelFocusRows`).
  Back goes to the priority's What we heard. A priority the office does not
  hold (both reads 404), a failed read, no gaps, or gaps that are all full
  leave the page as it is.
- **Your members by age, gender and race** (`CivicPanelMakeup`, in `CivicPanelNext.tsx`)
  with a composition once the stage is `ready`, in place of Who we're
  inviting next: every age, gender and race group of the composition (never
  places, which stay on the seats chart) under Age, Gender and Race, each
  "{have} of 100 seats" (`memberShare` times 100) with a bar of the same
  share. No comparison with the district: a full panel shows only its own
  makeup.
- **Rail**: the Invites card (`ManagedPanelControls`, only with a managed
  panel that is not stopped and a stage that is not `ready`, so it goes as
  soon as members reach the goal, before the wave job turns the status):
  one status line ("Your first invites go out {day}." from `firstSendDate`
  while building with no wave sent), once a wave has sent Next invites
  (`managedPanelNextInvitesAt`: `nextWaveAt`, else `firstSendDate` before
  the first wave) and Ready around (`readyWeekOf`, dropped once that week
  has passed), and Pause invites while building or Resume invites while
  paused through `PATCH /v1/contacts/civic-panel/managed` (ready and
  exhausted have no button). Pause is the only way to hold invites. A 409 from it (the
  status moved since the page loaded, like a ready civic panel that can't
  resume) reads the enrollment again and redraws the card in its real
  state, with no Try again; any other failure shows the error. Then Members,
  Reached in the last 30 days and Ready to ask (`CitizensPanelStats`, the
  numbers the Constituents section leaves to this page) and See
  members once anyone joined, which opens the built-in list's sheet led by
  its members by name (`crm/lists/CivicPanelMembers.tsx`), each opening
  `PersonOverlay`.
- **Chat**: `CivicPanelChatDock` pins the shared `FooterChatBar` and
  `ChiefOfStaffChatSurface` (`analyticsSurface` `civic_panel_dock`), the
  same dock as Ordinances and Community Issues. The bar's `placeholder` is
  this page's question, `COPY.chatPlaceholder` ("Ask who still needs to
  join your civic panel", with "civic panel" held together), or
  `COPY.chatPlaceholderFull` once the stage is `ready` (no one left to
  recruit), or `COPY.chatPlaceholderExhausted` ("Ask what your civic panel
  should weigh in on, or how to reach the rest") while `exhausted`, since it
  can still be asked; a page placeholder may wrap to two lines on a phone instead of
  being cut off.
- **Analytics.** The page fires `Contacts - Civic Panel Viewed` once per visit
  (members, goal, expected answers, `howCloseStatus` from the summary's
  `balance`, snake case or null while hidden, `managedStatus` none,
  building, paused, ready, exhausted or stopped, and `source` from the
  `?from=` every in-app link adds through `civicPanelHref`:
  chief_of_staff_home, chief_of_staff_chat, contacts, outreach, else direct).
  While building it adds `groupsAtShare` (`buildBloom`) and `tractsBehind`
  (`buildSeats`). A record's `Constituent Data - Contact Viewed` carries
  `onCivicPanel`. Every join or leave
  is server truth and fires from gp-api (contacts AGENTS.md).
- **Where your civic panel members live** (`BubbleShareMap` with
  `placeMapItems`)
  is the Constituents page section's (`CitizensPanelSection`), not this
  page's. The section is kept short for a phone: this page's count
  (`joinedOfGoal`, members over goal, or the count alone once members
  reach the goal, so the two never disagree), the
  map, and See your civic panel. Who is behind (Who we're inviting next)
  and the members' numbers live only on this page. The map is the
  summary's `bubbles`: tenth-mile cells (`PLACE_BUBBLE_CELL_DEGREES`) at
  their centers, a cell of one member included, never a member's id or
  point. maplibre's GeoJSON source clusters them (`cluster: true`,
  `clusterProperties` summing people and both shares), so close cells fold
  into one bubble with a count that unfolds as the map zooms in, and a
  click on one zooms to where it splits. A cell's `districtShare` already
  holds its part of the residents of its half-mile square nobody mapped
  lives in, and the source also holds `people: 0` rows, the half-mile
  squares nobody mapped lives in: they add to a cluster's
  `districtShare` sum only, and the
  circle layer's filter (`people > 0`) never draws them or a cluster of
  only them. A bubble is sized by its people and colored by the
  `petalBucket` rule as a map expression, blue over, orange under, the
  darker gray (`grayscale-700`) about even, all fully opaque: a cluster
  by its summed share against its summed share of residents, a cell
  standing alone by its half-mile square (`areaShare` against
  `areaDistrictShare`), since a tenth-mile cell expects less than one
  person and would always read as over. The popup shows the shares the
  color is judged by (`judgedShares`). The bubbles
  and their counts go under the basemap's first `place` symbol layer, so
  a town's name stays readable over the biggest cluster. The map
  stops at `BUBBLE_MAX_ZOOM` (15), where one cell is still wider than a
  bubble. Legend and list text are all `text-foreground`; only the dots
  carry color. The same map draws where answers came from on the priority
  results page. Under it, the list names the tracts (or precincts) holding
  `MAJOR_GROUP_SHARE` (3%) or more of the district, furthest under first,
  each on two lines: the name, then "12% of residents, 21% of members"
  (never a ratio; the legend reads "Joined more", "Joined less", "About
  right"). The chart copy is a `ShareChartCopy` per page:
  `MEMBER_SHARE_COPY` here, `ANSWER_SHARE_COPY` on the results page, so
  members never read as answers,
  from `composition`; with no member's place known it lists nothing, and
  the map still shows when there are bubbles. No
  bubbles yet (gp-api counts them in the background) or no WebGL
  (`MAP_UNAVAILABLE_MESSAGE`) leaves the list.
  A tract goes by its human `label` (first letter capitalized), else "A
  part of {place}" (`unnamedTract`), never its number; a precinct as filed. A bubble's count is the members
  in its cells, and the list compares shares, never counts. The hero's seats (`sourceSeats`) are
  the only seat chart left. Geometry and allocation are pure, in
  `components/panelCharts.ts`. Every drawn coordinate goes through
  `roundCoord` or `polar` (hundredths): a float's last digit can print
  differently on the server and in the browser, which React reports as a
  hydration mismatch.

## Import contacts (`crm/import/`, `uploads/`)

Serve and Win, behind `serve-import-contacts` (`useServeImportContactsFlag`),
and for Win only with Pro (`canUseProFeatures`, the same rule gp-api applies).
The upload pages gate server-side in `uploads/importContactsAccess.ts`: 404
with the flag off or for a Win campaign without Pro, else `isWin` from
`GET /v1/elected-office/current`. They are not Serve routes
(`SERVE_ROUTE_PREFIXES`) and keep the contacts nav item highlighted. Lists are
untouched: an upload never becomes a list card.

- **Wizard** (`ImportContactsWizard`): the outreach flows' full-screen shell
  (`OutreachFlowShell`: Exit beside the stepper, Back in the footer, Discard
  changes? once a file is picked, the header hidden while uploading), opened
  from Import contacts on the contacts page and on Import history. Its steps
  live in `useImportContactsSteps`, which returns each step's body, CTA and
  Back without a shell, so the email flow runs the same steps inside its own
  (`outreach/v2/email/AGENTS.md`); the wizard adds the shell and the success
  screen. File (read in the browser by `parseCsvPreview` for headers,
  examples and the row count; CSV only, 25 MB), columns (`prefillColumnMapping`:
  the latest upload's mapping when every column it used is in the file, else
  header names; Continue is held while first or last name is unpicked,
  picked on an empty column or leaves no one with both, and that dropdown
  is marked `aria-invalid` with the reason under it), then name and consent (which covers email: the email
  flow asks for none of its own). `/dashboard/contacts?import=1`
  (`IMPORT_CONTACTS_HREF`) opens the wizard once the page can offer it, then
  drops the param. Import presigns with the name,
  mapping and consent (`POST /v1/contact-uploads/presign`, which creates the
  upload), PUTs the file straight to S3 (the `/api` proxy on Vercel caps
  bodies at 4.5 MB), confirms it (`POST /v1/contact-uploads/:id/uploaded`;
  all three in `createContactUpload`, `importContactsApi.ts`), showing
  Uploading your file meanwhile, then the outreach flows' success screen
  (Your file is uploaded, See your import): gp-api reads and matches the
  file in a queue job. See your import opens that upload's page, and the
  sheet stays open until that page is the route, so the contacts page never
  shows in between.
  Files that are not CSV, over 25 MB, empty or over 100,000 rows are turned
  away when picked, and mapped columns come from the file's own headers, so
  a file the job rejects is rare.
- **Import history** (`/dashboard/contacts/uploads`, `UploadHistory`): one row
  per upload, status only; polls every 3s while any upload is processing.
  gp-api leaves out uploads whose file never arrived.
  Both upload pages render `DashboardLayout` themselves, each with a sticky
  white top bar. History: the title bar (`navHeader`, Import history) over
  Back and Import contacts, like the issue capture report. Detail: the title
  bar (the upload's name, repeated in the content below `lg`, where that bar
  is hidden) over Back.
  The contacts page's top bar carries Import contacts, which always opens
  the wizard. Import history is reached from `ImportHistoryCard`, right below
  the universe card once the org has an import: a section (Your
  imports, one muted line) over one row in `DistrictStatCard`'s style
  (Import history, the count, a chevron) with no status, since the alerts
  below carry what needs action; and from those alerts.
  While any upload is `needs_input`, the contacts page opens with an info
  `Alert` (`NeedsInputAlert`): one waiting upload names it and its count and
  links to its page (Review); several link to Import history (See import history). It is
  not dismissible and goes once the review is saved.
  Above it, a destructive `Alert` (`FailedImportAlert`) shows the failed
  uploads newer than the newest upload that did not fail: one links to its
  page (Open import), several to Import history. A retry or any later import clears
  it, so an abandoned failure does not stay on the page forever.
- **Fresh reads after an import.** `invalidateImportedPeople`
  (`importContactsApi.ts`) drops the org's cached people, counts, person,
  sources and activity. It runs when either poll sees an upload leave
  processing, after a review save or Accept suggested, and after Change
  match; without it the 5-minute `staleTime` shows pre-import data.
- **Upload detail** (`/dashboard/contacts/uploads/[uploadId]`, `UploadDetail`):
  while processing, or failed before the file was read (`rowCount` null), no
  counts or rows, and the meta line drops the row count. A failed upload
  shows gp-api's `failureReason` (what went wrong with the file), else a
  generic line, with Try again unless `failureKind` is `file` (a missing
  column, too many rows, an unreadable file or one that never arrived fails
  the same way again). Otherwise the counts, `NeedsInputReview`
  (answers saved together; Decide later changes nothing, and with answers picked it and Back ask "Discard changes?" first; each row offers its
  candidates, Someone else, New person and Skip, and Someone else searches
  `GET /v1/contacts` the way Change match does, since candidates are
  exact-name matches only), and `ProcessedRows`
  (paged with Show more; its search sits full width above the rows, with
  pills under it that filter to All, In or Not in your voter file, sent as
  `inVoterFile`, so someone an import added as new can be found and given
  a match by hand; cards below `lg`). A whole row opens Voter Data's own
  record (`PersonCardSheet`, the same sheet as the contacts page, full width
  on a phone) over the page, so the upload stays put; it passes the row as
  `uploadRow`, so the record's Change match acts on that row, and a saved change closes the sheet (the record shown is no
  longer the row's person). A choice reads
  name, address, then age (`candidateLabel`), so two people at one address
  still differ. The counts card reads Imported (already in, of them those
  this file gave new details, new people) always, then, only above 0, Need
  you to choose who they are (scrolls to the review), Need a first and last
  name and Skipped by you; the last two open
  `SkippedRows` (`outcome` `skipped` or `invalid`, 100 a page):
  a sheet with a table, a bottom drawer with cards below `lg`, each row with
  its row in the file (`rowIndex + 2`: the header is row 1) and the values
  we read. Download these rows pages through every row and builds the CSV
  in the browser, headed by the upload's own column names (plus Row), so
  importing the fixed file can prefill the same mapping. A cell that starts
  like a formula is forced to text, as gp-api's `csvEscape` does.
  Undo import sits in the top bar opposite Back once the upload is complete,
  needs input or failed (`CONTACT_UPLOAD_UNDOABLE_STATUSES`). It opens
  `UndoImportDialog`, a destructive `AlertDialog` that reads
  `GET /v1/contact-uploads/:id/undo-preview` each time it opens: how many
  people only this import added, and a warning when any of them has notes or
  activity, which stay recorded but no longer show. Confirm undo waits for that
  answer and for UNDO in the box under it (any case, spaces trimmed; Enter
  submits only then; the box clears when the dialog closes).
  `DELETE /v1/contact-uploads/:id` then drops the upload from the
  cached history list, invalidates the list and the org's people
  (`invalidateImportedPeople`) and goes to Import history.
- **Person panel**: with the flag on, on Serve or a Pro Win campaign,
  `PersonRecord` renders `person/ImportedContactInformation` in place of
  today's Contact Information card (Win keeps its status row and Voter
  Demographics card): Email, a "Came from upload <name>" line per detail from
  `GET /v1/contacts/:personId/sources`, and Change match only when opened
  with an `uploadRow`. A match belongs to an upload row, not a person, so a
  record opened anywhere else (the contacts page, the typeahead, issue
  capture) has no Change match. Its Came from links open the upload's page
  on the person's row (`uploadRowPath`, `?row=<rowId>` from the sources'
  `uploadRows`): `ProcessedRows` reads that one row
  (`GET /v1/contact-uploads/:id/rows` with `rowId`) and opens its record,
  where Change match acts on it. A row since changed or skipped is not
  processed, so the page opens as usual. Closing the record drops `?row=`.
  `ChangeMatchDialog` acts on that one row, opens as a step over the record at its size
  (`door-knocking/native/PanelDrawer`, as phone banking's call steps) and warns first when
  `hasActivity` (notes and activity stay with the old record). Import rows in
  the activity feed are `CONTACT_IMPORT` (`ContactImportActivityRow`): the
  title is the fields added on the person's first import (`isFirstImport`),
  else the fields that upload changed, or Nothing changed. Only a first import
  of a person gp-api created says added as a new person (by you, for a New
  person pick); later ones read Imported from.
- **Search by email.** A typeahead search with an `@` matches the imported
  email (gp-api), and a result whose email is the search shows it under the
  name (`ContactTypeahead`).
- **New contacts on Win.** People an import added who match no voter
  (`isNewContact`, derived from `source !== 'l2'`) are counted next to the
  voters, never inside them. gp-api's
  totals keep them in (`totalConstituents`, list-detail `people` and
  `reachability`, so pricing reads the total); `newContactsCount` (stats,
  list-detail `demographics`) and `newContactsReachable` (list-detail) are the
  subset, and the UI shows voters as total minus that. Win only, labels in
  `WIN_NEW_CONTACTS_LABELS` (`contactsLabels.ts`): `DistrictStatCard`'s New
  contacts added row with its info tooltip (hidden at 0), `ListsIndex`'s All
  voters and contacts card, the channel picker's header (a skeleton until
  the counts land, so the title never switches), the outreach audience
  step's reach line ("Message 8,912 voters and 198 new contacts added"; a
  list of only new contacts drops the 0 voters half), and Not in your voter file on typeahead rows and the record
  (`PersonRecord`, also its Registered Voter row). The universe's saved list
  keeps its `allContactsTitle` name, which is how outreach finds it. Create
  new list's Source filter (`source: ['voterFile' | 'imported']`, Win with
  the flag and Pro) rides the saved filter like `votedStatus`.
- **Imported in.** The list builder (`VoterFileStep`: Create a list and every
  outreach audience builder, email included; not door knocking) offers each
  import by its name (`wizard/ImportedInFilter`, options from
  `useImportedInOptions`: uploads that are `complete`, `needs_input` or
  `processing`), behind the flag and, on Win, Pro, once the org has one.
  Several picked means anyone in any of them. It saves as `contactUploadIds`
  and counts as a criterion (`isCriteriaFreeList`, the wizard's variable
  count). Eight pills inline, the rest in a View all sheet, as Precinct. An
  undone import's id stays on the list and matches nobody, so the pill reads
  "Undone import", still picked, until it is removed; `ListFilterSummary`
  names the imports the same way.
- Copy lives in `importContactsCopy.ts`, mode-keyed through
  `getImportContactsCopy(isWin)`: `SERVE_IMPORT_CONTACTS_COPY` holds every
  string (so the vocabulary check reads it) and `WIN_IMPORT_CONTACTS_COPY`
  swaps its nouns (the voter file, voters, your campaign). Every import
  component takes `isWin`; a new string with a mode noun needs its Win
  override. Analytics: `docs/contacts-analytics.md`.

## Patterns

Moved to [`../../../docs/contacts-patterns.md`](../../../docs/contacts-patterns.md) (~55 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## Gotchas

- Optional catch-all route (`[[...attr]]`) means `/dashboard/contacts` and `/dashboard/contacts/whatever` both render the same page — sub-routing is internal. `/dashboard/contacts/lists/<id>` is also served by the catch-all (ENG-10725 removed the literal `lists/[listId]` route); the provider’s `extractPersonIdFromPathname` explicitly returns null for the `lists` segment so it can never be fetched as a person id, and `extractListIdFromPathname` only matches exactly `lists/<id>`.
- Voter-file payloads can be huge — pagination + cursor are mandatory; never request without them.
- A feature flag gates parts of `PersonOverlay` (see `app/shared/experiments/`).
- This route is shared by Serve (elected office) and Win campaigns, and is the default Win experience (the `win-voter-data` flag was removed after the rollout hit 100%): the nav entry is added in `DashboardMenu.tsx` (`WIN_CONTACTS_MENU_ITEM`, `campaign` category) for every Win campaign, pro and non-pro. Pro gating is per-action, not page-level (ENG-10495): a non-pro Win candidate sees the real district aggregates and a blurred preview, and the Pro upgrade modal fires when they search, pick a non-default segment, open a person, or download. Backend mirrors this — `findContacts` rejects search/named-segment requests, `findPerson` rejects person-detail reads, and `downloadContacts` rejects downloads for non-pro, but the base list + `GET /v1/contacts/stats` are open to non-pro. **The base-list preview is synthetic, not real voter data (ENG-10508):** for a non-pro requester `findContacts` returns fabricated rows from `previewContacts.utils.ts` and never fetches real people rows — a frontend blur is not a real boundary (the values are copy-pastable), and our data contracts forbid sending real voter PII to non-pro users. It still reads the aggregate district stats to set the preview's `pagination.totalResults` to the real count rather than a fabricated one, while every row stays fake. The district totals the page actually renders come from `GET /v1/contacts/stats` via `districtStatsQueryOptions`, not from this response. The frontend blur on those rows is now just an upsell cue over fake data, and it covers every column (name/gender/age included) so a copy/paste test can't mistake the fabricated rows for readable real data. See **Unresolvable districts** below for the no-district case.
- **Unresolvable districts are predicted client-side, not discovered by failing.** `ContactsTableProvider` carries two signals plus their union:
  - `isDistrictUnresolvable` — proactive, `useOrganization()?.district === null`. `GET /v1/organizations` returns a resolved `district` on every org and `OrganizationProvider` loads it eagerly with SSR-seeded `initialOrganizations`; `OrganizationsService.makeFriendly` resolves it as `overrideDistrict ?? position?.district`, byte-identical to the precedence `ContactsService.resolveDistrictInfoFromOrg` uses to decide whether to 400. So a null district predicts the 400 without spending a request. Strict `=== null` (not `== null`): the `Organization` type declares `district` as a required nullable key, and an absent field should fall back to asking the server rather than hiding a page that might work.
  - `isVoterDataUnavailable` — reactive, kept because `assertVoterDataEligibility` (the federal/state voter-file rule) throws the same `VOTER_DATA_UNAVAILABLE` code from a district-carrying org and needs campaign, district, and ballotLevel together, so it can't be predicted client-side.
  - `voterDataUnavailable` — the union. Every read-path query is gated on it: the provider's `contactsQuery` (gated on the proactive predicate alone — gating on the union would let the query's own error disable the query that produced it), `useListRowDetail`, `ListDetailSheet`, and the wizard's count/overlap-count.

  The page (`crm/VoterDataUnavailableState.tsx`, support handoff to `support@goodparty.org` with the office and org slug prefilled) renders an unavailable state. **It unmounts the whole 560px column, the top bar, and `CrmAssistant` rather than disabling queries** — `DistrictStatCard` and `ListsIndex`'s `AllContactsCard` both observe the shared `['contacts-stats']` key, and React Query fires a query when ANY mounted observer is enabled, so `enabled: false` on one of them would change nothing. One known divergence: a dangling `overrideDistrictId` (set but unresolvable in the election database) makes the server proceed while the client predicts failure — the client is deliberately more conservative there.

  **The predicate lives in `app/dashboard/shared/useDistrictResolution.ts`, not in this provider.** `ContactsTableProvider` is mounted only on the contacts route, so polls (Serve), door knocking, campaign manager and onboarding cannot read its context — they call the hook directly. The provider consumes the same hook, so there is one definition of "unresolvable". **Serve is why this matters:** `canUseProFeatures` is `isPro || electedOffice`, i.e. always true for an `eo-` org, so the district gate is the only protection Serve has and the Pro gate does nothing for it.

  Every district-gated endpoint is now gated client-side: `GET /v1/contacts`, `POST /count`, `POST /overlap-count`, `GET /list-detail`, `GET /contacts/:id` (the deep link — `PersonOverlay` mounts outside the empty-state branch), `GET /contacts/download` (refused inside `useContactsDownload`, before the anchor click — it is a top-level navigation, not a fetch), `GET /contacts/stats` (all nine callers), and the door-knocking pack/turf reads. The one deliberate hole is `AudienceStep`'s **non-pro** case; its district case is gated.

  **Two traps this class of gating keeps setting.** First, `enabled: false` is not enough wherever a consumer branches on `status !== 'success'` or `isPending` to render a spinner — a disabled query is neither success nor error, so it spins forever. `useTotalConstituentsWithCellPhone` therefore returns an explicit `isUnavailable`, and every such consumer branches on that _before_ its loading branch. Second, `queryClient.prefetchQuery` ignores `enabled` entirely, so `ConfidenceAlert` gates by not calling it.

  Polls **blocks** rather than degrades (product call, 2026-08-06): a poll sent against an unknown audience cannot be priced, and `calculateRecommendedPollSize` was returning `NaN` from `MAX_CONSTITUENTS_PER_RUN - undefined` straight into the audience options and cost preview. `polls/onboarding/OnboardingPage` renders a terminal state mirroring the existing `NotEnoughConstituents` bail-out and routes to `/dashboard/contacts`, where the state above already explains the problem and offers support — so polls does not repeat the support handoff. That terminal state is checked **before** the `< 500` viability guard, which required `statsQuery.data` and so never fired for these orgs.

  `CountsInfoModal` and `PathToVictoryStep` already degraded to a hidden row, but both also reported an error on failure — so a write-in office generated error noise on every onboarding run. Both are gated now.

- **Naming is Win-vs-Serve and must never cross over** (ENG-10448): Win reads "Voter Data" / "voters"; Serve reads "Constituents" / "constituents". Win must never say "constituent". The strings live in one place — `app/dashboard/shared/contactsLabels.ts` (`CONTACTS_DATA_TITLE` + `getContactsLabels(isWinContext)`) — consumed by the page heading/subheading (`CrmContactsPage`), the typeahead and assistant, the lists index and list-detail sheet, the wizard, the sidebar items (`DashboardMenu`), and the mobile title (`DashboardLayout`). Add new user-facing copy through that helper, not as a local literal, so the surfaces can't drift. `filters.config.ts` section titles are the one exception the helper can't cover directly — that config renders byte-identically for door-knocking's `TurfDetailsSheet.tsx`, so it must stay untouched. `PersonOverlay.tsx`'s "Voter Demographics" `InfoSection` heading (Serve-visible) is still a hardcoded literal and needs the same treatment if that surface is ever touched.

## Analytics

Moved to [`../../../docs/contacts-analytics.md`](../../../docs/contacts-analytics.md) (~10 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## Related

- `helpers/createVoterFileFilter.ts` — filter payload builder.
- `app/dashboard/outreach/` — consumer of saved segments.
- `gpApi/api-endpoints.ts` — voter-file endpoints.
- `packages/gp-api/src/contacts/CLAUDE.md` — the system-level CRM doc: backend flows (filter resolution, materialization, write-back sweeps, assistant tools), data model, and the debugging playbook.
