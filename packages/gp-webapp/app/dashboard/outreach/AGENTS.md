# app/dashboard/outreach/

Voter outreach hub. Lets a campaign create text/voicemail/script/social outreach to voter audiences and tracks impact. Note: the directory is `outreach/` even though the tech design refers to it as "voter-outreach."

**Copy.** This hub's flows are the reference implementation for
`docs/product-copy.md`. Step titles are questions ("Who do you want to
reach?", "When should it go out?"), captions are one short sentence, and
shared strings live in `v2/*Purposes.ts` / `v2/channelMeta.tsx` /
`constants.tsx`. Read that file before adding or editing any string here, and
reuse an existing phrase over inventing a new one.

**`v2/` is mounted by Serve too, so every string here has two readers.** An
elected official has constituents, an office and a term — no voters, election,
candidate or ballot, and no "campaign" in the run-for-office sense (an
outreach campaign is fine). Add a Serve-framed string by giving the component
a mode-keyed copy object, never by renaming the Win one: Win copy must not
change. `SERVE_PHONE_BANKING_AUDIENCE_COPY` in
`v2/phone-banking/PhoneBankingFlow.tsx` is the shape. The history table's and drawer's own strings (titles, the name column, empty states, call results, archive errors) are `v2/outreachHistoryCopy.ts`. Full rule, the banned
list, and the check that enforces it: **`docs/product-vocabulary.md`**.

**Email** lives in `v2/email/` (see its `AGENTS.md`) and is reached at `/dashboard/outreach/email` behind `win-email-outreach`; the hub's Email tile navigates there. An email draft's drawer footer reads Schedule email, and the hub's `handleResumeDraft` sends it to `/dashboard/outreach/email?draft=<id>` rather than through `DRAFT_CHANNELS`, which mounts text and robocall in place. Email rows carry `outreachType: 'email'`, which the hand-rolled `OutreachType` does not list, so they are matched with `isEmailRow`. In the history an email reads Scheduled while paid and waiting, Sending while it goes out, then Done (`historyStatus.util.ts`); the Results column reads "N clicked (X% CTR)" off the send's `deliveryCounts`, clicks over sent (a dash until it starts); the channel filter offers Email once an email row is listed; a non-draft email row's drawer shows `EmailDrawerSections` (its delivery Statistics and the email).

## A row's date

A history row and its drawer's byline ("Sent Dec 15") read one day,
`outreachRowDate` in `v2/outreachDate.util.ts`: a paid draft's
`plannedSendAt`, then the day a text goes out (`scheduledLocalDate`), then the
send instant `date`, then `createdAt`. A Serve text stores its day only in
`scheduledLocalDate`, with `date` null, so without it the row read as the day
it was bought, days before it went out and before the day its name, the
contact card and the chat give.

A Serve text is handed to a person in Slack at purchase, who can text
before `scheduledLocalDate`. `sentOn` is the day it really went out, filled
from the results file's earliest outbound row or set by staff in gp-admin,
and `outreachRowDate` shows it ahead of everything else. Without it, a row
is never dated after its first reply: the list rows carry `firstReplyAt`
(the send's earliest inbound reply, from `GET /outreach` and
`GET /outreach/serve`), and a reply on an earlier day dates the row instead,
the rule the priority chat's `sentOn` already follows.

## Duplicate and the row menu

Every history row ends in a More actions menu (`OutreachHistoryTable`'s
`rowActions`), and the details drawer has a Duplicate menu beside its close
(`ListDetailsSheetShell`'s `headerActions`); its other actions stay in its
footer. While that menu is open the sheet is not dismissible. Duplicate
clears the drawer's row, which unmounts the menu before it reports itself
closed, so the drawer drops that guard whenever it has no row; otherwise the
next drawer opened could not be closed. Duplicate copies a text, robocall
or phone banking list into a new one of the same kind: the hub reads the row's
detail (and, for phone banking, its call list for the script) and opens the
channel's flow seeded from it. `SmsFlow` and `RobocallFlow` take
`duplicateOf`, which seeds the list, the name (`duplicateName`: "Duplicate -
{name}") and the message or script, opens on the audience step on the `custom`
purpose, and never touches the original row: no `draftOutreachId`, no
autosave of it, no date. A copy saves its own draft the way a new outreach
does, from the message on. Phone banking rides its existing `initialScript`,
`initialName` and `preselectedListId` seeds. Each opens with flow source
`duplicate`. A free campaign that already holds a draft of that channel gets
no Duplicate for it, since gp-api keeps one draft per channel. An email row
(while `win-email-outreach` is on) duplicates on the email page:
`/dashboard/outreach/email?duplicate=<id>` reads the send and mounts
`EmailFlow` with `duplicateOf` (`v2/email/AGENTS.md`). The Serve hub
(`constituent-outreach/`) wires the same menu: Duplicate on phone banking,
on texts while `serve-sms-outreach` mounts the text flow, and on emails while
`serve-email-outreach` mounts the email flow (in place, from
`GET /v1/outreach/serve/email/:id`), and on sent polls while
`serve-self-serve-polls` mounts the poll flow (`constituent-outreach/AGENTS.md`). A social post duplicates on both
hubs through `SocialFlow`'s `duplicateOf`: the post's purpose, message and
platforms and a "Duplicate -" name, opening on compose, never its row or
draft. A social draft offers none: it has no post yet, only draft state. A door knocking campaign duplicates on its own page on both hubs:
`/dashboard/door-knocking?create=1&source=duplicate&duplicate=<id>` reads the
anchor's detail and opens `CreateListFlow` with `duplicateOf` (a "Duplicate -"
name and its talking points) and its list preselected, on the who step. Its
turfs are never copied; a door knocking draft offers none. The row menu also
archives a Done or Canceled row (and restores an archived one) through `PATCH
/v1/outreach/:id/archive`; door knocking keeps archive in its drawer, since a
campaign archives through its own routes.

The row menu also carries the row's drawer footer actions, in the drawer's
words (`listDetails/rowFooterActions.ts`, which the drawer's own footer reads
its resume channel, cancel copy and lifecycle from too): a draft's way forward
and Delete, Update card and resend, Edit message and Cancel text or robocall,
Continue calling (or Call this list), a phone banking list's Delete, and Mark
outreach done. The ones that leave the page run from the hub; the ones with a
confirm or sheet open the drawer with it up (`OutreachDetailsDrawer`'s
`initialAction`), which waits for the detail or turfs that action needs and
opens nothing when the row no longer allows it.

## Results

Every channel's results use one card and one vocabulary:
`v2/listDetails/OutreachResultsCard.tsx` ("Based on N {texts sent / emails
sent / ...}", then each outcome as a count and its share of that one total)
and `v2/outreachResultsCopy.ts` (Sent, Delivered, Not delivered, Responded,
No response, Opted out). A stat that means the same thing on two channels
reads the same on both, so never say "unsub" or "Unsubscribes" for an opt-out.
Each person counts once, by their last status on the campaign: someone who
replied and then opted out is Opted out, never also Responded (gp-api's text
and poll results reads do this).
A completed text row's history Results column reads "N responded" on Win and
Serve. A Win text whose delivery receipts have been read adds Delivered and
Not delivered ahead of Responded (`notDelivered` on the results read; null on
Serve, whose fulfilment file carries replies only), and No response counts
from Delivered. A completed phone banking list's card is based on calls made
(`entriesCalled`): each call outcome, then its answers counted by call
(`callsBySupport` on Win, `callsByFollowUp` on Serve; a call counts toward an
answer when anyone on it gave it), so no share is over a different total.
A door-knocking campaign's card (`v2/DoorKnockingResults.tsx`, above its
turfs) is based on doors knocked across every turf, from
`GET /v1/door-knocking/campaigns/:anchorId/results`: the knock outcomes, then
Support and Will vote on Win or Needs follow-up on Serve, each counted by door
(a door reads Answered when anybody behind it answered). Its history row reads
"N answered". An email's card reads Delivered, Not delivered (bounced), Clicked with
its share marked CTR, Opted out (the send's unsubscribes), Opened
(approximate) and Marked as spam.

## The outreach hub

`page.tsx` (server component, fetches rows + compliance) renders
`v2/OutreachHubPage.tsx` directly — the hub (`v2/`) is the unconditional
outreach page for every candidate, and every tile opens its own new flow:
`SocialFlow`, `PhoneBankingFlow`, `RobocallFlow`, `SmsFlow` (all with
upgrade-at-entry), and door knocking navigates. There are no tile-swap flags.
The text gate (Pro/compliance) runs in front of the SMS tile.

**Every way into a text/robocall campaign now lands on the v2 flows, and the
hub is the only page that mounts them** (a chat card's proposal mounts one
over the conversation, below). A campaign-plan task CTA (campaign
tracker, campaign manager) and Know Your Opponent's suggested message all link
to `/dashboard/outreach?compose=text|robocall`, and
`components/OutreachComposeDeepLink.tsx` resolves those params, runs the
channel's gate, and hands the hub a `ComposeRequest` — it mounts no flow of
its own.

Linking beats mounting in place because the hub owns exactly one instance of
each channel flow plus the gate in front of it; a second mount would duplicate
both. `util/composeOutreachHref.util.ts` builds the URL, and the press site
rides it as `?source=` (allowlisted, so the query string cannot inject an
arbitrary value into `ClickCreate`) — without that every task CTA would report
as a plain `deep_link`.

Three seeds ride the deep link into the flow: `campaignPlanDueDate` (a task's
due date, persisted on the outreach record and forwarded into the CAS Slack
notification — for robocall this is on the `POST /v1/outreach/robocall` draft
contract), `initialScript` (text and phone banking; opens the flow on the
`custom` purpose, the one that never AI-drafts, so a preset message is not
immediately drafted over), and `preselectedListId` (applied once its row
arrives in the picker; an id naming no list of yours is a missed preselection,
never a broken step). A chat card's proposal mounts the flows itself
(`shared/agent-chat/cards/proposalFlows.tsx`): the Serve surfaces for Chief
of Staff, and Win's own flows for a Campaign Manager card: `SmsFlow` behind
the same text gate the SMS tile runs, `PhoneBankingFlow` and `SocialFlow`
on their default surfaces. A card's text, Win or Serve, saves a draft under
the card's `proposalKey`, and the send names that draft
(`sourceDraftOutreachId`) while gp-api moves the key over once paid, so
the card reads as sent only then (`shared/agent-chat/AGENTS.md`, "Cards"); the Win phone banking
and social creates take the key alone, never a Serve link's priority. It adds two seeds: phone
banking's `initialName`, and `proposedAudience` on phone banking and SMS, an
audience the agent counted but did not save. For text and phone banking, on
Win and Serve, the provider saves that audience itself and passes
`preselectedListId` instead, so both open the standard flow on the message
with the purpose and the list done behind it: every step in the stepper,
Back to the list (picked in the picker) and then the purpose, Continue
onward as usual. Where a flow opens is `v2/landingStep.ts`'s
`outreachLandingStep`: the message when the audience is settled and so is
the message, written or to be drafted for a settled purpose; the
audience step when only the message (or the purpose) is; otherwise the
purpose. An event invite with no message still asks its details first. A
card's message is always there, so a card whose
audience saved lands on the message, and one with no audience to save lands
on the picker with its message held for compose. `SmsFlow` takes
`audienceSettled` (the caller saved and picked the list) and otherwise runs
its one order, purpose → audience → compose → schedule → review, the same
as every other entry. With `win-sms-preview-edit-results` on, the Win surface
adds a `preview` step right after compose (`SmsPreviewStep`, `mode`
`create | edit`, no Edit button: Back returns to compose). An uploaded non-GIF image is cropped on the compose step itself: `SmsCropStep` (`react-advanced-cropper`, corners theme, stencil clamped to the phone's 2:1 to 1:2 range, opening centered at 80% of the largest box that fits so the dimmed edge shows, image fixed: no wheel or pinch zoom, no pan; corners, edges and grid stay hidden until Crop is pressed, and Done hides them again, on desktop and mobile alike; Crop and Remove image sit in one bar under the image, rendered by `SmsCropStep` itself) renders in `SmsComposeStep`'s `imageEditor` slot, and compose Continue waits for the cut, then swaps `image` for the cropped JPEG, cut in natural pixels from the kept original so a re-crop never compounds; the preview, draft upload and Peerly send all use it. The preview's step events carry `mode: 'create'` (the edit sheet is not a flow, so it fires no step events). The review step shows the same `PhoneMessagePreview` (`phonePreview` prop) on Win with the flag on. `PhoneMessagePreview` is a fixed-height phone whose thread scrolls. The same flag adds **Edit message** to a scheduled Win text's drawer footer
(`v2/sms/EditSmsMessageSheet.tsx`: `SmsComposeStep` and `SmsPreviewStep` in `edit`
mode, image shown but fixed, a Cancel beside Continue that returns to the drawer, Save changes on the preview beside a Back to the message, `PATCH /v1/outreach/:id/sms/script`, then the
`Outreach - SMS Message Updated` event). With the flag on the drawer's Message section is the styleguide `PhoneMessagePreview` (outreach image, script through `withSampleFirstName`, sender from the script's "Paid for by" line) on Win; flag off or Serve keeps the plain script card. Removing the "Paid for by" line (when the saved script had it) disables Continue and Save with a one-line error, as the API 400s it. `isLockedForEdit` or a 409 swaps it for "queued for
sending" copy. A deep link's `?listId=` is not settled: the id is
unverified until the picker matches it, so it lands on the audience step.
On Win a flow that lands on the message derives the Peerly phone list for
the card's list once per open, as the audience step's Continue would have;
a failure goes back to the audience step, where the error and its retry
live. `PhoneBankingFlow` asks the same function twice: on open (no list is
resolved yet, so the who step at most) and once a preselected list matches
a picker row, when a handed-over script, or an `initialPurpose` with no
script (not an event invite), moves it on to the script. `proposedAudience` (still accepted by both flows) opens the
audience step
in the builder already filled in (`useOutreachAudience`'s reset seeds it), so
the list is saved where the flow always saves one: when the official confirms
and names it. A proposal that asks a sample (`sampleSize` under its `count`)
carries `proposedAudience.sample`, and the save posts it as the list's
`sample` along with the count overlay, so the list is the frozen draw of
people this channel can reach rather than the live filter; the builder's
count, and so "Continue (N)", reads the sample's size. A reset clears it with
the other builder fields.

Only the managed invite (below) asks people to join the civic panel. Every
other Serve text, a priority card's included, carries no JOIN line and no box
to add one, and the flow ignores a card's `civicPanelAsk`. gp-api refuses a
Serve create carrying a JOIN line, so a typed or pasted one cannot slip
through. The compose step catches it first: a message carrying any wording in
`CIVIC_PANEL_JOIN_LINES` shows contracts' `CIVIC_PANEL_JOIN_REFUSED_MESSAGE`
(the server's words) under the field, and Continue does not advance.

A Serve text from a priority card (`proposalLink.priorityId`) ends on the
residents' calls to action together: the reply instruction the assistant
wrote as the body's last line ("Reply YES or NO."), then the opt-out directly
under it with no blank line (`withOptOutUnderLastLine` in `smsCompose.util.ts`,
applied by `loadMessage` to every message the flow writes, and to the opt-out
put back). The preview and the create both read that one message. Round two
is the same outreach's second send, so it carries the same message.

A priority text's follow-up (`roundOneOutreachId` set) reads **Draft** in the
history until its recipients are picked and **Scheduled** after, never In
review (`historyStatus.util.ts`, off its list's `sampledAt`), and its drawer
says "Recipients picked <date>, from the groups you've heard least from". One
canceled because its draw found nobody says "Nobody left to text, so this was
canceled. We'll refund it."

`SmsFlow` also takes `initialPurpose`, which opens past the purpose picker on
that purpose the way a carried recommendation does; a chat proposal card
passes its `purpose`. With `initialScript` too, the seeded words are kept on
that purpose rather than opening on `custom`. The civic panel invite
(`build_citizens_panel`) is never offered in the purpose picker, on texts,
phone banking or door knocking: a text invite only goes out in the managed
panel's waves, through the `managedInvite` mode below, and a door or call
invite only from a civic panel short group (contacts AGENTS.md).

`PhoneBankingFlow`'s `civicPanelInvite` (`{ script }`, with
`preselectedListId` and `initialName`) is that call invite: the flow is
the script ("Does this call script sound right?", no Back) and a Create
call list press that creates on `build_citizens_panel` with the sheet
count sized to the list, then the ready screen. No purpose, audience or
sheets step, and the seeded script is never drafted over (tone and
Improve polish it). A list that never resolves says so under the script
and keeps Create call list disabled. Door knocking's twin is
`CreateListFlow` with `initialPurpose` `build_citizens_panel`, a carried
list and `initialTalkingPoints`: the points ("Do these talking points
sound right?") then the map, two steps, the campaign named after the
list.

`SmsFlow` also has a `managedInvite` mode (Serve only, `{ place, onSetUp }`)
for the invite GoodParty texts in the official's name to build their civic
panel. It is two steps under its own header (Civic panel invite): the
message, with its own title and caption, Back leaving the flow and Pick a
start date moving on; then the start date ("When should your invites start
going out?"), `ServeSmsScheduleStep` with its `variant` (its own words,
tomorrow to 30 days out with weekends closed, and a ready-week line in place
of the send-time lines), opening on the earliest day so starting now is one
tap, for an official not yet sworn in to start after they take office. No purpose, audience, image,
checkout or payment. The words save as a draft as they are written (on
leaving the message and on close, which says Draft saved): one Serve `text`
row per office, `draftState.channel: 'managed_invite'`, read back by
`GET /v1/outreach/serve/drafts/managed-invite` and reopened from the chat
card or the hub's Your outreach (Review the invite). Set up deletes it. The
editable body is `initialScript` (the first name merge tag a chip at its
start; `managedInviteDraft` writes it from the official's full name, office
and place in two paragraphs, and never names the civic panel). The JOIN line and the opt-out sit
locked under it as one block, the opt-out directly under the JOIN line
(`composeManagedInvite`, `MANAGED_INVITE_LOCKED_LINES`), and Improve sends the
whole invite and keeps only the body of the reply (`managedInviteBody`).
There is no checkbox: pressing Set up my civic panel (on the start date
step) is the approval, and a "By continuing, you agree..." line right above
the button (the shell footer's
`banner` slot) says what they agree to. The counter shows characters only, no
SMS segments, since the invite goes out as MMS. It posts
`/v1/contacts/civic-panel/managed` with contracts'
`MANAGED_CIVIC_PANEL_CONSENT_VERSION` and the picked day as `firstSendDate`,
and calls `onSetUp`. The first wave goes out that day (gp-api
`docs/adr/2026-11-17-managed-panel-first-wave-on-the-chosen-day.md`).

Once set up, the panel is one history row (`row.civicPanel`, from gp-api):
every wave reads as that row, labelled from the panel
(`historyStatus.util.ts`: Scheduled until a wave has sent, then In progress,
Paused, Done or Canceled). Once a wave has sent, its drawer shows the
results and replies of every wave so far, though the row stays `pending`. While `civicPanel.editable`, its row menu and
drawer footer offer Edit invite (`editInvite` in `rowFooterActions.ts`,
`onEditInvite` on the drawer), which the Serve hub opens as
`ManagedPanelInviteFlow` with `edit`: `SmsFlow`'s `managedInvite.edit` is
the message step alone, Save changes posts
`PATCH /v1/outreach/serve/:id/civic-panel-invite`, nothing autosaves, and a
409 says the invite can no longer change.

A text to civic panel members alone carries no LEAVE line either: STOP
already takes a member off the civic panel, so it ends like any other text.

**"Your civic panel" is the first card in every list-picking audience step**
(`OutreachAudienceStep`: text, phone banking and polls on Serve) for an `eo-`
org with `serve-citizen-panels` on and at least one member
(`audience/useCivicPanelAudience.ts`, mounted by `useOutreachAudience` and
passed as `audience.civicPanel`; the count is the civic panel summary's
`members`). Like the universe row, a tap resolves it to a real saved list,
reused when one exists, and selects it through `onSelect`: our name and
`civicPanelMember` alone (`audience/civicPanelAudienceList.util.ts`), so the
list is panel-only and every channel's members-only handling applies with
nothing new on the create paths, which all take its `voterFileFilterId`. The
list stays out of the picker's All lists and out of Constituent lists, where
the built-in Civic panel row is the same audience. Door knocking's who step
does not offer it: its door counts come from the voter pack, which has no
civic panel membership, so a panel list previews as the whole district.

Every rewrite (fresh draft, Improve, a tone pill, a carried-in body) strips
every JOIN or LEAVE wording it finds (all of contracts'
`CIVIC_PANEL_JOIN_LINES`, plus a model's partial echo of the ask): a fresh
body through `composeServeScript`, an Improve reply through
`restoreSmsSystemRegions` (`keepSystemRegions`). A body the model wrote also
loses any exact opt-out or "Paid for by" copy before it is composed. gp-api
refuses a Serve create with no opt-out or a second panel line, so a composer
bug cannot reach a send.

A compliance error on the compose step says what is missing and shows the
exact line to restore (`standardsFailureCopy` in `SmsComposeStep.tsx`), with an
"Add it back" button for the opt-out, greeting, name and disclaimer that puts
the line back where the flow writes it (`addOptOutBack` and siblings in
`smsCompose.util.ts`).

Behind `win-sms-auto-approve` (`useWinSmsAutoApproveFlag`, Win only), Continue
on the compose step and in `EditSmsMessageSheet` first calls
`POST /v1/outreach/sms/review` through `useSmsComposeReview`
(`v2/sms/useSmsComposeReview.ts`); flag off makes no call. A fail keeps the
step and `SmsComposeReviewNotice` shows each finding's
`SMS_REVIEW_RULE_COPY.candidate` line plus the model note. An unsure shows the
notice once and the next Continue on the same text goes on. A thrown error
(network, 5xx, the 10s client timeout) goes on silently. The result is keyed
to the exact script, so an edit clears it and the next Continue reviews again.

On a Win new text (not Serve, the managed invite or the edit sheet) the
compose card's bottom bar adds Bold, Italic and Add emoji on the left
(`v2/sms/SmsFormatBar.tsx`, on when `SmsFlow` passes `formatting`). Bold and
italic write the selected words as Unicode sans-serif lookalike letters
(`smsTextStyle.util.ts`; pressing again takes the style off), through the
TokenField's `transformSelection`. They refuse the name, the disclaimer, the
opt-out (contracts' `deriveSmsProtectedParts`) and every link
(`findSmsLinks`). Contracts' `toPlainSmsText` folds styled letters back to
plain before every standards rule, so a styled restricted word is still
caught; a styled link fails `invalid_url`. Emoji opens a fixed set in a
Popover, or a Drawer on a phone.

The compose step's `N chars` counter turns yellow past contracts'
`SMS_LONG_MESSAGE_LENGTH` (1,000), with a line asking for a shorter text,
and red past `SMS_COMPOSED_MAX_LENGTH` (2,000), where Continue stops.
Long texts are allowed, only discouraged.

`report_back` is never in the picker: its audience is one earlier send, which
only a priority's report back card names. That card opens the Serve `SmsFlow`
with `initialPurpose: 'report_back'`, its message seeded (the purpose is kept
rather than turned into `custom`), `reportBackForOutreachId` riding on the
create, and the proposed list's `sample.recipientsOfOutreachId` set, so the
list saved is that send's people, frozen.

The voter data page's "Choose a channel" picker (`contacts/crm/shared/channelPicker/`)
links here with the flow named — `?compose=text|robocall|phoneBanking|social&source=voter_data`
— and the audience beside it as `?listId=` (a saved list) or `?recommended=<variant>`
(a recommended list not saved yet — `docs/features/recommended-lists.md`). The
deep link opens that flow on arrival with the audience seeded, exactly as a
task CTA does; phone banking's non-Pro path is the tile's upgrade-at-entry
redirect, social has no gate. A bare `?listId=`/`?recommended=` with no
compose still lands on the tile grid. Both are read server-side in `page.tsx`
(`util/parsePositiveListId.util.ts` / `util/parseRecommendedListVariant.util.ts`,
anything unknown ignored) and handed to `ChannelTileGrid` as the carried
audience (`v2/audiencePreselect.ts`'s `AudiencePreselect`). Every
audience-taking tile spends it on open — SMS, robocall and phone banking
through their open callbacks (the hub holds it as `tilePreselect` until the
flow closes), door knocking in the URL it navigates to — so whichever channel
the candidate picks receives what they arrived with. A recommendation is
fetched by the flow for its own channel (`preselectedRecommendedVariant` →
`useOutreachAudience`) and answers the purpose step on its own: every variant
belongs to one intent (the contracts' `RECOMMENDED_LIST_VARIANT_INTENT`, which
gp-api's registry test asserts it agrees with), and
`audience/recommendedListMapping.util.ts`'s `purposeForRecommendedVariant`
inverts `intentForOutreachPurpose` to name the purpose, so each flow's
fresh-open reset lands on the audience step with that purpose set — phone
banking drafts its script for it there, as a tap on the card would — and the
recommendation arrives as the selected card (see the audience step row below).
The list is created when the candidate presses Continue.

Phone banking's upgrade-at-entry: a non-Pro click on the tile redirects
straight to `/dashboard/pro-upgrade` (firing
`EVENTS.ProUpgrade.Compliance.LockedItemClicked`) instead of a legacy Pro
modal. The predicate is `ChannelTileGrid`'s own `canUseProFeatures`
(`!!campaign?.isPro || !!electedOffice`, not imported from
`ContactsTableProvider` — that hook is contacts-scoped) and a pending
`useElectedOffice()` query is never read as a refusal.

## v2/ — the Voter Outreach 2.0 hub (phases 1-2 + 3-4 slices)

Moved to [`../../../docs/outreach-v2-hub.md`](../../../docs/outreach-v2-hub.md) (~199 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## Texting opt-out list

A Pro Win text's audience step (picker mode, not a managed invite) shows an
outline Texting opt-out list button under the cost line
(`OutreachAudienceStep`'s `belowPrice`). It opens
`dashboard/shared/textOptOutList/TextOptOutList` over the flow, the same
list `/dashboard/account/opt-out-list` shows (reached from the account
settings card): search with `ContactTypeahead`, confirm, and the person is
logged as a manual text interaction with `opted_out`. The list is add-only.
An add resets the flow's derived phone list, so the next Continue builds it
again without that person. A reset bumps a build generation, so a build or status poll still in flight when it lands is dropped rather than restoring the old list. Escape closes the list through the flow shell's
`onEscapeKeyDown`, since the drawer hears Escape before the list does. An
add fires `Outreach - Opt Out List User Added` with `surface`
(`sms_audience` or `account_settings`).

The step's count is `POST /v1/p2p/phone-list/count`: distinct, geo-targetable
cell phones with opt-outs scrubbed, the same people the phone list build
uploads. So a Win text's Continue reads plain "Continue" (Serve keeps
"Continue (N)") and the step never names how many people are opted out.
A failed count never falls back to the list-detail reach, nor to a count
from before the failure: the step says so under the price, the row reads
"We couldn't count this list right now." and Continue becomes Try again,
which refetches it. One audience shows one number: `SmsFlow` counts the All
voters row and every Recommended card with a saved list on load, under the
same query key the selected list reads, and passes them as
`OutreachAudienceStep`'s `countedReach`, so picking an option changes no
number and switching away keeps it. All voters is counted as the whole
district (no `voterFileFilterId`) before and after its list is saved. A card
not saved as a list yet keeps its own count.
The draft's `plannedRecipientCount` is that same counted number, so its
history row and drawer read what the step showed; a draft saved before
this reads its old figure until it is saved again. A save is a full
replace, so while the count is loading or failed it writes the last count
known for that list (this open's, else the reopened row's), never null. `Outreach - Draft Saved`
and the gated save's `Campaign Created` `recipientCount` still read the list-detail reach
count; `Draft Resumed` and the draft delete read the row's planned count.

## SMS compliance cutoff

gp-api decides when texting is too late for a race and returns
`smsCompliance` (`open` | `closing` | `closed` | `not_applicable`) with
`smsCutoffDate` on the campaign; the webapp reads it through
`shared/smsCutoff/useSmsCompliance` and never does date math (missing means
`open`). `closed` is authoritative over any TCR status.

The cutoff is shown only in context, mostly as a hover reason, never
announced. Every closed reason is `SMS_CUTOFF_COPY.closedReason` ("The
{Oct. 15} deadline to get verified for texting has passed.").

- **Membership and gate.** `deriveMembershipState` returns `texting: 'closed'`,
  so `useOutreachGate('sms')` returns `'closed'` AHEAD of `'pro'`: Pro cannot
  reopen texting, so a free candidate gets the notice, not a pitch for a text
  that could never send. Other channels are untouched.
- **SmsFlow** renders the notice (`SmsCutoffNotice`, surface `sms_flow`,
  titled with the closed reason) in place of the whole flow, before build
  mode, a resumed draft or the gate, and `useDraftGate` never opens the gate
  for `closed`. `OutreachGate` has a `closed` screen (surface
  `outreach_gate`) for an upgrade whose Continue finds the window closed.
- **The text tile opens the notice.** `ChannelTileGrid` renders the closed text tile greyed ("Not available for
  this race") with the closed reason in a styleguide `Tooltip` on hover. A
  click opens `SmsCutoffNoticeDialog` (surface `text_tile`) and never fires
  `ClickCreate`. Keep it a door, not a tooltip-only dead end: the hub is
  where candidates past their cutoff look for texting, and while the tile
  was inert the notice (and its Viewed event) reached nobody. While
  `closing` its corner tag is `SMS_CUTOFF_COPY.countdownTag` ("Verify by
  {cutoff}").
- **Deep links.** `OutreachComposeDeepLink` opens `SmsCutoffNoticeDialog`
  (surface `compose_deep_link`) for `?compose=text`, which covers every link
  that opens a new text, and never fires `ClickCreate` for it.
- **History.** A texting draft reads "Texting closed" (ahead of the tier)
  with the closed reason on hover (`HistoryStatusText`'s
  `textingClosedReason`), and its drawer footer is a disabled "Texting
  closed" beside Delete, wrapped in a focusable span so the same tooltip
  opens over a disabled button.
- **Voter data channel picker.** `ChannelPickerSheet` drops SMS below social,
  renders it as a disabled row (no link), and shows the closed reason as a
  tooltip on hover and as the row's subtitle on a coarse pointer.
- **Pro pitches stop selling texting.** `ProPitchPanel` swaps the sms
  value card for `gateCopy.ts`'s `PRO_COPY_SMS_CLOSED` (voter data,
  robocalls, phone banking, door knocking) and drops the verification card.
  Before purchase (the value card is showing) it adds one small info `Alert`
  with the closed reason, for every channel. `shared/P2PUpgradeModal`
  (every line sells texting) never opens once closed, and
  `shared/ProUpgradeModal` swaps its texting lines for voicemail and
  door-knocking ones (flag on, its `general` pitch reads
  `GENERAL_PRO_COPY_SMS_CLOSED`).
- **Analytics.** The notice fires `Outreach - SMS Cutoff Notice Viewed` /
  `Completed` itself, with `surface`; a host fires nothing. Its robocall,
  phone banking and social links reopen this hub with `?compose=`, so a host
  on the hub passes `onPick` to close itself first.

## Gate (milestone 2)

Moved to [`../../../docs/outreach-gate.md`](../../../docs/outreach-gate.md) (~12 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## Shared support files

Moved to [`../../../docs/outreach-shared-support-files.md`](../../../docs/outreach-shared-support-files.md) (~14 KB). Grep it for the file, class, or route you are working on; do not read it whole.

## Analytics

**One outreach event for every channel, carrying `medium` + `fanout` — never
one event per channel.** The three per-channel `Outreach - <channel>: Complete`
events went dark one at a time when this hub replaced the surfaces that fired
them, and nothing noticed for a month. `Outreach - Campaign Completed`
now fires from every flow (`SmsFlow` on payment settling, `RobocallFlow` on the
hold settling, `EmailFlow` when confirm takes the card, `SocialFlow` on Save,
phone banking when the last entry in a list is called), and `Outreach - Campaign Created` fires on every channel
before it, so created → completed is one funnel with no channel-shaped hole.

**Win and Serve are the `product` property, not a second event name.** One
`Outreach -` namespace for both, and `outreachProduct(isServe)` derives the
cut. `isServe` is REQUIRED on `OutreachEventInput`, so a shared surface that
forgets it fails the typecheck rather than reporting every Serve campaign as
Win. A two-name split would make every cross-product total a union, which is
the shape that let the per-channel Complete events go dark one at a time.

`util/outreachAnalytics.ts` is the one place the payload is shaped, and its
omission rules are the whole point: `recipientCount` is omitted on social (a
post has no recipient count), `price` is omitted on a free channel, a tracker
origin travels as both halves or neither, and `campaignName` is absent on the
manual-log paths that name nothing. `voterContacts` mirrors `recipientCount`
under the retired Complete events' name so their charts survive the cutover —
build on `recipientCount`. Never hand-build these props: a 0 where a property
should be absent reads as a real measurement.

**Every channel flow knows where it was opened from.** The hub, and the door
knocking page for its create flow, hand each flow an `OutreachFlowSource`
(`util/outreachAnalytics.ts`). `OutreachFlowShell` puts it on the stage
events beside `locked`, which means "this attempt started behind the Pro
wall": `v2/gate/useLockedAtOpen.ts` freezes it once per open, after the gate's
`resolved` says membership has loaded, and the shell holds stage events while
it is still null. Each flow's `OutreachGate` passes it, with the
label of the button that opened the gate, into `Pro Upgrade - Flow Started`.
Every flow takes `source` as a required prop, so a new mount cannot forget
it. A gate opened from a new button has to record that button's label, the
way `useDraftGate.saveDraft(cta)` does.

`medium` uses the campaign tracker's `TaskChannel` vocabulary, not
`OutreachType`; `outreachChannel()` is the whole cross-walk, and it exists
because the two disagree in five places (`p2p`, `nativeDoorKnocking`,
`nativePhoneBanking`, `events`, `poll`). A Serve poll reports `medium: text`
and is told apart by `outreachType: 'poll'`. Full schema, the fan-out rule and
the migration: **`docs/features/voter-outreach-analytics.md`**.

## Patterns

- **Context-driven**: `OutreachContext` holds the outreach rows. Components read from context rather than threading props through action menus.
- **Audience downloads** go through `helpers/createOutreach.ts` and `helpers/createP2pPhoneList.ts` — don't reinvent the file shape.

## Draft-first purchase flow (text/p2p)

The paid text flow persists the campaign BEFORE payment: entering the review
step in `v2/sms/SmsFlow.tsx` creates the outreach with
`draft: true` (server stores it as `pending_payment`, hidden from
`GET /outreach`), and the draft's id rides in the checkout session metadata as
`outreachId`. The SERVER finalizes (Peerly + CAS Slack) during payment
completion — the client no longer POSTs the campaign after paying, it just
refetches the list. A tab that dies after payment loses nothing: the Stripe
webhook finalizes the draft on its own. Going back from the review step
discards the draft id; re-entry creates a fresh draft (stale ones stay hidden
server-side) — EXCEPT on a milestone-2 resume, where review converted the
candidate's saved `draft` row in place (`draftOutreachId`) and discarding its
id would send the re-entry into a 409. Robocall runs the same shape through its own contract
(`POST /v1/outreach/robocall` + the pay step's authorization hold).

A robocall whose pay-time hold is DECLINED lands `pending_payment` on the spine
and `hold_failed` on the satellite, and that row stays visible in history (the
one `pending_payment` row the backend no longer hides). It carries a `robocall`
block (`OutreachRobocallDetail` on the list row — `audioKey`, `callbackNumber`,
`billableCount`, `settleState`), and `row.robocall?.settleState ===
'hold_failed'` is how every surface flags it: `historyStatus.util.ts` labels it
"Payment failed", and `OutreachDetailsDrawer` renders a payment-failed note plus
an "Update card and resend" footer. That footer calls the same `onResumeDraft`
path a saved draft's does, so the hub routes it into `RobocallFlow` as a resume.
That footer is the ONLY way into it: the robocall tile and `?compose=robocall`
resume `draft` rows only, so a payment-failed call never blocks starting a new
one. The resume lands on the schedule step with its PAST send date dropped — the candidate must pick a fresh future date — then
the pay step re-posts `POST /v1/outreach/robocall` with `draftOutreachId`, which
`convertDraft` now accepts for a `hold_failed` row, re-deriving billing while
the row stays `hold_failed` until a new authorization hold lands. A candidate
who leaves the pay step unpaid still sees "Payment failed" and can resend
again. A repeat decline shows the pay step's existing retry card. No re-record: the recording,
script and caller-ID number are reused. The audience is too, unless the candidate
presses Back from the schedule step, which reaches the audience step (and no
further) so the resend can go to a different list, repriced server-side.

The pay step's Stripe session comes from `CheckoutSessionProvider`
(`app/dashboard/purchase/components/`). When gp-api refuses to create it, the
provider shows the 4xx `message` as-is (Stripe's own validation text
included); a 5xx or a non-JSON edge response keeps the generic "Failed to
create checkout session", and every error report carries the HTTP status.
It used to read a `data.error` field gp-api never sends, so every refusal
reached the candidate and the error reports as that one generic line (2026-10-06).

## Gotchas

### Shared

- Status labels in `constants.tsx` are mirrored on gp-api — keep them in sync if either side changes.
- **`OutreachType` is hand-rolled in four places** (`gpApi/types/outreach.types.ts`, `hooks/OutreachContext.tsx`, `constants.tsx`'s `OutreachTypeKey`/`OUTREACH_TYPES`, and `util/getEffectiveOutreachType.ts`'s `VALID_OUTREACH_TYPES`) instead of importing the contracts `OutreachType` enum. Consolidating onto the contracts enum is a real cleanup, deliberately deferred rather than folded into a feature ticket — file it separately if you're touching this area again.
- **`nativeDoorKnocking` is in three of those four, and its absence from the fourth is deliberate.** `VALID_OUTREACH_TYPES` is named like a type registry but is really the allowlist of types a **task** may open a create-flow for, and the knock transaction is the only writer of a `nativeDoorKnocking` envelope — `createOutreachSchema` rejects the type from clients outright. Adding it there would let `TasksList` open a flow modal for a channel that has no create flow. Don't "fix" the inconsistency without renaming the constant to match what it actually gates.
- **Card copy and default campaign names are two records per channel, and the custom purpose is excluded from the second one.** A purpose card's label answers "what do you want to do"; a name suggestion is the title the campaign carries in outreach history forever. Sharing one record means the next copy correction silently renames campaigns (#1385), and it means "Write my own message" / "Write my own script" — a purpose with no subject to name — becomes a campaign name verbatim. The audit as of #1385 plus this change: **social, phone banking, Serve social, and Serve phone banking** auto-fill from the purpose, so each reads its own `*_PURPOSE_NAME_SUGGESTIONS` (`SOCIAL_PURPOSE_NAME_SUGGESTIONS` / `PHONE_BANKING_PURPOSE_NAME_SUGGESTIONS` / `SERVE_SOCIAL_PURPOSE_NAME_SUGGESTIONS` / `SERVE_PHONE_BANKING_PURPOSE_NAME_SUGGESTIONS`) and all four flows skip the fill for `custom`, leaving the field empty and the CTA disabled until the candidate types one. **Robocall is not affected and needs no guard**: `goToSchedule` names the campaign off the selected _list_ (`"<list> robocall"`), never the purpose, so `ROBOCALL_PURPOSE_LABELS` only ever feeds cards. A channel (or surface) that starts naming campaigns off its purpose has to add its own suggestions record; `socialPurposes.test.ts` / `phoneBankingPurposes.test.ts` / `serveSocialPurposes.test.ts` / `servePhoneBankingPurposes.test.ts` / `serveSmsPurposes.test.ts` each assert no purpose shares a string across the two records, which is what keeps them from collapsing back into one. **SMS is the partial case**: its auto-name is list-and-date driven (`"<list>, Sep 4"`, no em dash), and a name the user edited keeps following the send date while it still ends with the date the flow added, so the purpose only ever supplies the fallback used before a list is picked — `SERVE_SMS_PURPOSE_NAME_SUGGESTIONS` on Serve, the flat `'Text message'` on Win. `custom` therefore does not leave the field empty here; it falls back to that same neutral string, which is why the record keeps a `custom` entry rather than omitting it.
- **Every newly scheduled Serve text gets the 3-business-day ops lead.** Ops schedules each Serve send by hand, so `ServeSmsScheduleStep` closes today and the next 2 business days (`getDisabledState`) on every Serve path: plain texts, civic panel invite steps and a priority's two-round text. The managed civic panel's start date is the exception: its first wave opens from tomorrow (gp-api `assertManagedFirstSendDateAllowed`), and later waves take gp-api's own two-day lead. The two rounds are bought and scheduled at once, so they share the first send's gate and round 2 adds no day. gp-api enforces the same rule on every Serve text and poll create (`assertServeSmsSendDateAllowed`). See `docs/features/serve-sms.md`, "Send timing".
- **A missing `CHANNEL_META` key degrades silently, and `getChannelLabel` is why.** It falls back to capitalizing the raw type, so an unmapped channel renders as a plausible-looking `NativeDoorKnocking` in a grey badge rather than throwing. `CHANNEL_META` is typed `Record<OutreachType, ChannelMeta>`, so widening the union is what forces the entry to exist — keep that typing.

### Door knocking in the outreach surfaces

- **The shared list details drawer lives in `v2/listDetails/`, and the outreach drawer is its reference caller.** `ListDetailsSheetShell` (container, 608px content column, close inside that column, header/body/footer split), `ListDetailsMetric` (Overview cell, the two-column grid, the labelled filter-pill group, the section overline) and `ListDetailsFooter` (the action row) were lifted out of `OutreachDetailsDrawer` so `door-knocking/native/TurfDetailsSheet.tsx` could land on the same anatomy. They stay here rather than moving somewhere neutral because this drawer is the one the canvas draws and the one every channel already opens; door knocking is the surface that joined it. **What each caller keeps is the body**, since the two answer about different objects — an envelope read from `GET /v1/outreach/:id`, or a saved list whose figures come from the voter pack and a frozen route. That is why `Metric` carries `pending` and `progress` that only door knocking passes: the shared cell is the union of what the two needed, not the intersection. The shell's `DrawerTitle` renders `asChild` as a `span`, because every caller's `header` already carries the visible `h2` with the same words and two headings reading the same campaign name is one more than the sheet has sections to head.
- **The footer is a closed set of four modes (`v2/listDetails/footerMode.ts`), keyed on lifecycle × "can this candidate do anything about it from here".** Lifecycle comes from the **displayed status label**, not from `status`, so the footer can never contradict the badge two inches above it — a p2p row with a live Peerly job reads "Done" while its spine status is still `paid`. Self-serve is the two channels we run ourselves. The consequences worth knowing: a scheduled **paid** campaign gets `automatic` ("This is sending automatically. No action needed.") rather than the canvas's `edit`, because Peerly sends it and there is no edit or delete endpoint anywhere to put behind those two buttons — `edit` lands in the door-knocking drawer instead, on an unknocked list, which really does have both. `in_progress` + self-serve is `continue`, which is where phone banking's "Continue calling" sits; the labels are one map (`CONTINUE_LABELS`) in `footerMode.ts` so a second drivable channel cannot invent a second verb. **Door knocking takes no primary from this footer at all now.** A campaign is several turfs, each listed in the drawer with its own knock CTA, so one bottom button would have to pick a turf for the candidate — the next-unfinished-turf plumbing that used to do that is gone with it. Its `continue` footer carries only Mark outreach done, which is the one act that is about the campaign rather than about a turf. `CONTINUE_LABELS.doorKnocking` is still the source of the per-turf label, read by `CampaignTurfList`. **A list nobody has worked yet reads a different verb (ENG-11066/ENG-11070)**: `footerMode.ts`'s `continueLabel(channel, progressCount)` reads `ZERO_PROGRESS_LABELS` ("Call this list" / "Walk this route") instead of `CONTINUE_LABELS` when the channel's own progress count (`phoneBanking.peopleCalled` / `doorKnocking.loggedCount`) is `0` — the same rule `app/volunteer/components/AssignmentCard.tsx`'s `resolveAction` already shipped for the volunteer assignments page (PR #1742); this drawer's loading-state placeholder (the href isn't known yet) keeps the plain `CONTINUE_LABELS` copy, since progress isn't known either at that point. Draft, In review, Denied and Pending payment have no canvas position, so they get no primary — inventing one for them is exactly the fifth mode the closed set exists to prevent, and `ListDetailsFooter` now DROPS the whole canvas row in `none` so a caller that passes a primary has it ignored rather than rendered. A milestone-2 `draft` row never reaches this footer at all: the drawer renders its own node (`draftFooterAction`, above) with Delete beside the step still in the way, so neither the canvas row nor the shelf below applies to it. **In review and Denied do get the shelf.** `none` used to return null unconditionally, which meant a row reading In review had no control on any surface able to move it: the legacy `POST /outreach` path writes `pending`, which non-p2p rows render as "In review", so every pre-VO-2.0 request that was never fulfilled sat in history permanently. That is the opposite of what "history is never hard-deleted" is for, so the secondary slot answers for those states. Archive is ours rather than the canvas's, which is what lets it speak where the primary cannot. **Archive is not a cancel**: `OutreachService.setArchived` writes `archivedAt` and nothing else, so archiving a p2p row that is booked with canvassers takes it off the candidate's list without stopping the send — cancelling a booked send is the CAS console's job. **`done`'s canvas primary ("Show results" / "Show post") was deliberately not landed**: phone banking's results are in this drawer's own body, `OutreachSocialAsset` carries no post URL (which is why the canvas itself draws that button disabled), and no other channel has a results surface — a permanently disabled button is not a design to port.
- **The door-knocking tile hands its audience over in the URL, and stops there deliberately.** Every other tile opens a flow in place and passes the carried audience as props; door knocking navigates, so it travels as `?listId=` or `?recommended=` — the same params the voter data page's "Send outreach" links use to reach this hub, parsed on the far side by the same `util/parsePositiveListId.util.ts` / `util/parseRecommendedListVariant.util.ts`. A recommended variant is fetched on the far side for door knocking (so it arrives with its precinct cut), held in `CreateListFlow`'s own state the moment it lands (the page spends the param on apply, which drops the prop and its query, and the card has to stay on screen after that), and applied through the same `applyRecommendation` a card tap uses (the who step then paints that card pressed, `WhoStep`'s `activeRecommendationVariant`) — one that names a saved list waits for the picker's rows first, exactly as the `?listId=` arrival does, because applying before the row is there builds the list a second time instead of selecting it. The far end is `door-knocking/native/createFlow/CreateListFlow.tsx`, which matches the id against the who step's own picker rows before applying it, so a deleted, archived, foreign or invented id is a missed preselection and never a broken step. **The param is deliberately not stripped from the address bar** the way `OutreachComposeDeepLink` strips this hub's: there the deep link opens a flow on mount and the id is spent immediately, whereas the door-knocking create flow opens whenever the candidate presses Create list, so stripping on arrival would throw the list away before anything could read it. Because it stays, the arrival is spent **in state instead of in the URL**: `CreateListFlow` raises `onPreselectApplied` the moment it applies the id, and `NativeDoorKnockingPage` records it as spent above the flow's mount boundary — the flow is unmounted on every close, so its own ref cannot remember, and without this a dismissed list would snap back on each reopen. It is recorded as the spent **id**, not a boolean, so pressing the tile again with a different list still preselects. **And arriving with a list does NOT auto-open the create flow** — that is a separate deferred decision with a named precondition (`/v1/door-knocking/pack` latency and reliability), argued in `door-knocking/VOTER-OUTREACH-2.0-AUDIT.md`; a deep link that auto-opened would land in exactly the false "No matching households" state that deferral exists to avoid. Don't wire it here without re-reading that section.
- **A `nativeDoorKnocking` row's figures ride `OutreachDetail.doorKnocking`.** The block carries the turf id, the route id, the turf's live name, doors / knockable people / logged, and the turf's `completedAt` + `archivedAt`. gp-api fills it by hopping the envelope's `doorKnockingRouteId` to `door_knocking_route.doorKnockingTurfId` (`@unique`, so route → turf is one hop and no column was added), and its counts come from the SAME `DoorKnockingTurfCountsService` aggregate the door-knocking rail reads. **Do not compute a door, people or logged figure here** — a second derivation of a number already printed on the rail risks two different numbers for one quantity, and the rule is one quantity, one number. A walk whose saved list has been tombstoned gets no block at all: the envelope and its paid route survive a soft delete, the list does not, so the drawer says so rather than rendering cells that can only read "—". See `packages/gp-api/docs/door-knocking.md`.
- **Those figures are the ANCHOR turf's, never the campaign's, so every surface that prints them guards on `turfCount === 1`.** A door-knocking campaign is many turfs under one Outreach anchor, and the history list collapses the siblings into that anchor (`collapseDoorKnockingCampaigns`, which attaches `turfCount`). `OutreachDetail.doorKnocking` is still read off the anchor's own route, so on a collapsed row its doors / people / logged describe ONE turf while the row is named after the whole campaign. There is no campaign-level rollup yet, so the answer everywhere is to withhold the number rather than print a wrong one: two call sites do it — `OutreachDetailsDrawer`'s progress bar and `OutreachHistoryTable`'s `RowMetric`, which shows a dash (already that function's answer for a row with nothing to report). `RowResults` no longer reads these: it shows doors answered off the campaign-wide results read (`GET /v1/door-knocking/campaigns/:anchorId/results`), so a multi-turf row has a number. **The Overview cells were the fourth and the section is gone**: its Date, Name and Channel were the header two inches above, and the Doors/People pair beside them was the anchor's, withheld on every multi-turf campaign anyway. The table's two were missed when the collapse landed and printed one turf's figures under the campaign's name until #1950 caught it. Per-turf figures live on the drawer's sibling list, which reads `GET /v1/door-knocking/campaigns/:anchorId`. **If a rollup is ever added, these are the readers to revisit together** — a fourth surface that forgets the guard fails silently and plausibly, which is how the table's two did. **`status` and `archivedAt` are NOT among the four**: both are rolled up inside `collapseDoorKnockingCampaigns` (done only when every turf is, on the shelf only when every turf is), so no surface guards them and none should start. A correction every reader needs belongs in the collapse; a figure only some readers can print is what the guards are for. The footer's "Continue knocking" no longer reads the anchor either — it opens the first UNFINISHED sibling off the campaign turfs query, because a campaign whose anchor is finished still reads In progress and that link used to open a route with nothing left to knock.
- **A campaign has its own lifecycle writes, and the per-turf routes stayed per-turf.** `POST /v1/door-knocking/campaigns/:anchorId/complete` and `.../archive` write every sibling envelope in one guarded `updateMany`, and the drawer's footer calls them: "Mark outreach done" while the campaign reads In progress, Archive/Restore once it reads Done. **`canArchiveFromDrawer` is gone** — the `turfCount === 1` guard that used to withhold both archive buttons, whose own comment called its removal the definition of done. What replaced it is `campaignTurfs.length > 0`, which also covers the tombstoned-list case the old `Boolean(doorKnocking)` gate covered and improves on it: a campaign whose anchor turf was deleted but whose siblings live can now be archived. **Do not "fix" anything here by fanning the TURF routes out**: `POST turfs/:id/archive` and `.../complete` are the walk's own footer and its `finishAndArchive`, so a fan-out there shelves a whole campaign when a canvasser finishes one turf of it, and completion has no undo anywhere in this product. That is why the campaign got its own pair rather than a `scope` flag. The `turfCount === 1` guards on the progress bar and the table's two metric cells are untouched and still wait on a server-side rollup of doors, people and logged — deleting `canArchiveFromDrawer` does not license deleting those.
- **The archive seam: door knocking owns the write, and this drawer goes through it.** There is no longer a pair of flags to keep in step — `DoorKnockingTurf` has no `archivedAt` at all, and the `Outreach` envelope's is the whole lifecycle — but the routing rule survives the mirror that motivated it. Archive/Restore here calls `POST /v1/door-knocking/campaigns/:anchorId/archive`, never `PATCH /v1/outreach/:id/archive`: the door-knocking routes are the ones carrying the turf scope and the idempotence guards (one shared timestamp across siblings, a repeat press moving nothing), and the generic envelope route has none of them and no outreach-type guard either. The archived STATE is still read off `doorKnocking.archivedAt` rather than `row.archivedAt`, because the block arrives with the detail and a row opened by deep link has no cached copy to be right about. `useTurfLifecycle` remains the walk's caller of the per-turf route, and `campaignLifecycle.ts` is this drawer's caller of the campaign one.
- **The `done` footer's primary slot is empty because nothing can go in it — audited, not overlooked.** `done` itself renders: Delete on phone banking, Archive/Restore, and door knocking's archive note. What is missing is only the canvas's CTA. **"Show results" has no destination:** no route renders campaign results, and the sole outcomes view is a section in this drawer's own body (`nativePhoneBanking`'s "Results", off `OutreachDetail.phoneBanking`) — so on the one channel that has results, the button would point at itself. Door knocking is not an exception: `TurfDetailsSheet` shows doors/people/logged, which is progress, not outcomes. Text and p2p do store per-recipient `respondedAt`/`optedOutAt` (`ContactInteractionText`, swept hourly), but nothing aggregates them and the sweep documents its own Peerly ingestion as unverified — validate that feed before publishing a rate off it. Robocall materializes recipients and captures no outcome at all: `answeredAt`/`voicemailLeftAt` are written only by the manual per-person log, which sets `outreachId: null`. **That one is not a sweep we forgot to wire, it is a phase that does not exist:** no robocall vendor is integrated — CallHub is named only in prose, Peerly's reports are its SMS product, and the channel has no send step — so a robocall "Show results" is blocked behind a vendor decision, not behind UI work. **"Show post" cannot be backed at all** — `OutreachSocialAsset` is generated copy, there is no publish step anywhere in the product, and no URL is recorded on the asset, in a webhook or in an audit row. If results ship, they belong in the body beside Overview the way phone banking's do, not behind this slot. Do not add a disabled button here.

## Related

- `packages/gp-api/src/outreach/AGENTS.md` — the backend module: the social endpoints and their campaign-materials grounding, draft-first purchase finalization, and the Peerly seams.
- `helpers/createOutreach.ts`, `helpers/createP2pPhoneList.ts`.
- `gpApi/outreach.api.ts` + `gpApi/types/outreach.types.ts` — shared shapes; the social endpoints live in `gpApi/api-endpoints.ts` with contracts from `@goodparty_org/contracts`.
