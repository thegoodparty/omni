# Text delivery layer (shared: Serve SMS now, polls later)

<!-- Moved verbatim from outreach/AGENTS.md so the auto-loaded AGENTS.md stays small. Edit here. -->

One wire, two products. The layer resolves recipients, scrubs opt-outs,
hands the send off and ingests what comes back; it knows nothing about polls
or SMS. The test for whether something belongs here: would it still be true
if Slack were swapped for Twilio? Scrubbing opt-outs, yes; ranking themes,
no. Design: `docs/features/serve-sms.md`, "Layer 1: Delivery".

**Trigger.** The `outreachTextSend` pg-boss job (`{ outreachId, sendSeq,
agentHandoff? }`), sent by the Serve SMS purchase handler's post-purchase
step, the staff poll approval (first send and each expansion), a priority's
round 2 draw and a managed civic panel's free claims (a wave, and its
confirmation text). Every producer sends it through `sendMany` with
`outreachTextSendJob()` (`util/outreachTextSendJob.util.ts`): keyed on
`<outreachId>:<sendSeq>`, so a second send of one pair while the first job is
still queued or running is dropped, and grouped per outreach, so two jobs for
one outreach never run at once. The poll approval sends it inside
the claim's transaction. The worker, `OutreachTextSendJobService.send`, reads
`message`, `imageUrl`, `scheduledLocalDate` and `voterFileFilterId` back off
the row and calls `OutreachTextDeliveryService.requestSend`. The
product-shaped half of the input is assembled there on purpose:
`requestSend` takes an audience SPEC, not an outreach id, so polls can hand
it a random sample without the layer learning what a poll is.
`agentHandoff` is the one field that is not an id: a managed wave's agent
plan (`mode`, `sendAt`, `timeZone`), decided when the wave was claimed and
stored nowhere until delivery writes the hand-off row from it. A hand-off
row belongs to one send: it is keyed by `(outreachId, sendSeq)`, so a poll
expansion, which reuses its outreach under a higher `sendSeq`, gets its own
row, and a managed wave (always `sendSeq` 1) reads its row with
`sendSeq: 1`. A send gets a row in two cases. It arrives with an
`agentHandoff` (a managed wave), and that plan is used as given: delivery
never reads `serve-text-send-api` for it. Or it arrives with none, and
`runClaimedSend` builds one when the org owner (`loadSendContext`'s
`official`, not an approver: paid sends and polls have none) is not
`isInternalUser` and `getFeatureVariant` reads `serve-text-send-api` as `on`
(`off` is the default; no variant, an unconfigured Amplitude or any other
value is no plan). The built plan is `{ handler: 'api', mode: 'shadow' }` with
the zone `resolveSendWindowTimeZone` gives the org's district state and
`sendAt` at 11:00 local on the job's `scheduledLocalDate` (`agentSendTimeOn`),
but never before now (`max`): a poll expansion carries its outreach's original
date, and a poll can be approved after its date, so an unclamped `sendAt` would
be past the overdue cut-off and flagged on the next sweep. A weekend date is
fine. It is written in the recipients transaction and passed to the Slack
post, which then carries the "gp-api is building this" note. A retry first
reads the `handler: api` row already stored for `(outreachId, sendSeq)` and
rebuilds the plan from it, so a retry after a failed Slack post posts the same
note and schedule even if the flag has since flipped off; the flag and the
district are read only when no such row exists. Redelivery is a no-op on
`skipDuplicates`, so it cannot add a second row. A send with no row yet is
evaluated at send time, not frozen at checkout: a flag turned on after
purchase applies to a send that has not been handed off yet. Decision:
`docs/adr/2026-12-16-non-panel-serve-sends-share-the-text-handoff.md`.

**What the job completes and what it retries.** Completed with a log line,
because no retry can change the outcome: the outreach does not exist; the row
has no saved list / message / send date; its list is a round 2 sample not
drawn yet (only the draw sends one); and `requestSend` returning a
`terminalReason` (the spine refusing the send — canceled, unpaid, already
sent — a send that cannot be made at all, or an unfunded one). Retried, then
dead-lettered (which pages): anything that throws — S3, Slack, the database —
because the send is idempotent under retry. A deploy aborts a running send
between recipients or just before the handoff; it hands its claim back and
the retry sends.

**The funding gate.** A send is handed off only if it was paid at checkout
(`Outreach.stripeCheckoutSessionId`, or the expansion's own for `sendSeq`
above 1), or is a free managed civic panel wave or panel confirmation: a
Serve `text` with `fundedBy: goodparty_pilot` linked to a wave of its own
org's enrollment, or `fundedBy: goodparty_panel_confirmation` linked to its
own org's panel (`managedPanelConfirmationForId`), the panel not `stopped`,
and `serve-citizen-panels` still on for the official who approved it. `OutreachTextSendFundingService.check` is asked twice: by the job
before it builds an audience, and by `requestSend` before its claim, whose
`pending -> in_progress` filter repeats the database half of the rule
(`fundedTextSendWhere`) so a stop landing between the two still matches
nothing. A refusal acks with
`terminalReason: 'unfunded'`, writes no CSV, posts nothing to fulfilment,
leaves the row where it was, and raises the alarm: the
`managed_panel.funding_alarm.count{kind="send_refused"}` metric behind the
`serve-managed-panel-unfunded-send-refused` Grafana rule, a CRITICAL log
line, and a notice in #bot-tevyn-api. A row that is not `pending` is not a
funding question and raises nothing. Every legitimate send passes because
the SERVE_TEXT purchase claim stamps the session on texts, polls, round 2
follow-ups and expansions, and a Serve text never prices at zero, so the
free-purchase path never reaches one. `ManagedPanelFundingReconcileService`
(the `managedPanelFundingReconcile` schedule, 11:47 UTC, dev and prod)
re-checks every Serve send that moved past
`pending_payment` and was created in the last week (so one left alone keeps
paging daily), and every free wave or confirmation still `pending` four hours
after its claim, and raises `serve-managed-panel-funding-mismatch` on any it cannot
account for. Test orgs are left out of the unpaid-send check: Test mode's
civic panel writes its priority question as a sent, unpaid text that never
reaches a vendor.

**Claim before handoff, not a check after it.** `requestSend` CASes the spine
`pending → in_progress` FIRST. A read would not close the window: a user can
cancel between the check and the handoff, and by then a human has the CSV.
Once the row reads `in_progress`, `cancelOutreach` (which accepts
`in_progress` only for a p2p row, never a `text` send) is refused
rather than racing the send. The claim IS the spine advance; any
failure after it hands the claim back, guarded on `in_progress` and on this
caller's own `Outreach.sendClaimedAt` stamp, so a late revert never clears a
newer claim.
An expansion (`sendSeq > 1`) claims, reverts and fails its own
`OutreachPollExpansion` row (`pending → in_progress`) and never writes the
spine, which is already past `pending`. A sample draw that returns someone an
earlier send reached logs at error.

**A worker that dies after the claim is recovered by the job's retry.** The
catch only runs for a thrown error; an OOM or a kill mid-send leaves the row
`in_progress` with no recipients and no hand-off, and the plain claim would
refuse every retry. The job is grouped per outreach, so a job that finds the
row claimed runs after the attempt that claimed it died or passed its
timeout. `requestSend` re-claims the spine row in one conditional
`updateMany` on the exact `Outreach.sendClaimedAt` stamp when no
`OutreachTextRecipient` rows and no `OutreachTextHandoff` row for the job's
`sendSeq` exist, and
writes its own stamp. The stamp is there for an expired attempt that is still
running: right before the Slack post a send checks it still holds its own
stamp and throws if not, and its hand-back and its fail are scoped to its own
stamp, so it can neither post beside the retry nor undo the retry's claim
(`docs/adr/2026-11-11-text-send-reclaim-on-pg-boss-retry.md`). The re-claim
only takes a stamp older than the moment the retrying attempt started, and
each claim writes a fresh stamp right before its update, so a claim written
after a retry began (a concurrent attempt's, never a dead one's) is never
taken and two concurrent retries cannot both win. Two limits remain: a retry
that starts after a live attempt's re-claim committed cannot tell it from a
dead one (the per-outreach job group rules that out), and the stamps are
app-host clocks, so skew between hosts larger than the retry delay (about a
minute) would refuse a legitimate retry. Not recovered,
on purpose: a null stamp (claimed before the column existed; recover by
hand), an expansion (its recipients share the outreach's rows, so "none yet"
proves nothing), and a send that died after writing recipients but before the
post (it may or may not have posted, and a duplicate post is worse than a
late one).

**The counts mean one specific thing.** `excludedOptedOutCount` is how many
people THIS audience lost to the scrub — they matched the filter, had a cell
phone, and were dropped for having opted out. An org with 1,000 historical
opt-outs whose filter reaches 5 reports 5, not 1,000. `excludedDuplicateCount`
is the same shape for phone dedupe. `audienceResolved` says whether either
number was measured at all: when false they are 0 meaning "not measured", not
"none". Getting an honest number required a change of MECHANISM, not
arithmetic — handing the opt-out ids to people-api as an exclusion filter
means those rows never come back and there is nothing to intersect, so both
this service and `outreachServeSmsCreate.service.ts` pass an EMPTY exclusion
set upstream and apply the scrub in-process through `resolveFilterAudience`'s
`isEligible` hook, positioned after the cell-phone check and before
dedupe/cap. `PeerlyPhoneList.excludedOptedOutCount` still has the old wart;
do not copy it.

**The phone scrub.** A STOP revokes texts to a number, but the opt-out
scrub above is by person, and the voter file can put more than one person on
one number. So every send also drops anyone whose cell is a number that
opted out to the org (`ContactInteractionTextService.findOptedOutPhones`:
`outreach_text_recipient` joined to its opted-out interaction row), counted
in `excludedOptedOutCount`. A send with `asksToJoinCivicPanel` also drops any
number an earlier invite of the org's texted, counted in
`excludedDuplicateCount`, because the managed panel's invite criteria
exclude people and a second record on the same number would be invited
again. Both run in `isEligible` beside the person scrub, and after the draw
on the sample branch (people-api cannot filter by number), so a sample can
come back short by those numbers. Decision:
`docs/adr/2026-12-09-text-sends-scrub-opt-outs-and-invites-by-number.md`.

**The CSV key is deterministic**: `${outreachId}-${sendSeq}.csv`, so a
redelivered message reuses the object rather than resampling a different
audience. A reused CSV reports `audienceResolved: false` with a real
`recipientCount` — a completed handoff, not a refusal. Bucket is
`OUTREACH_TEXT_CSVS_BUCKET` falling back to `TEVYN_POLL_CSVS_BUCKET`; the
first is unset in every environment today and the object is an idempotency
record rather than a deliverable, so the two products sharing one bucket is
fine. The poll bucket's S3 notification filters on prefix `input/`, and these
keys have no prefix, so writing here cannot trigger the analysis pipeline.

**The handoff is a port, not a Slack call.** `TEXT_DELIVERY_HANDOFF_PORT`
(`interfaces/textDeliveryHandoff.interface.ts`) is bound in `OutreachModule`
to `util/textDeliverySlack.util.ts`'s `sendTextDeliverySlackMessage`. That
binding is the only line that changes when a real vendor replaces the human
step. The token is a constructor argument of the service, so leaving it
unbound takes down every test that builds `OutreachModule`, not just the
delivery ones. The message carries a per-send button at
`GP_ADMIN_BASE_URL/dashboard/outreach-results/<id>` so the send's identity
travels with it instead of being retyped, and posts to the existing
`SlackChannel.botTevynApi` rather than a new channel constant — a new channel
env var is `undefined` until it is configured in three environments, and the
preview smoke test then fails for a reason that looks nothing like its cause.

**Every gp-api post to `#tevyn-api` goes through the bot Web API.**
`SlackChannel.botTevynApi` is an `apiChannelId` channel, so
`SlackService.message` sends with `chat.postMessage` and the hand-off post
uploads with `filesUploadV2`, both as the goodparty app, which is a member.
`SLACK_BOT_TEVYN_API_CHANNEL_ID` holds the real channel id (`C…`). Don't put
it back on a webhook pair: a webhook URL needs a `B…` id, and a webhook post
that fails is dropped with only a warning.

**An agent wave's post carries a fenced block** (`outreachId`, `sendAt`,
`timeZone`, `mode`, `handler`, `env`, `repliesKey`) the swarm reads to schedule
the send and name its reply export. `agentHandoff` on the handoff is what sets
it; a manual wave's post is unchanged. For `handler: api` the block has no
`repliesKey` and the note says gp-api is building the wave through the Scale to
Win API, so the runner never builds it
(`docs/adr/2026-11-23-panel-waves-send-through-the-scale-to-win-api.md`).
The swarm's upload at `repliesKey` is ingested
by `OutreachPanelRepliesService` (contacts `docs/flows-managed-civic-panel.md`,
"Agent replies"). The tevyn bucket's policy lets only the swarm host role put
under `agent-replies/`, and object ownership is bucket-owner enforced so gp-api
reads what it did not write.

**Ingested replies close the hand-off.** `OutreachTextIngestService` sets every
`queued` `OutreachTextHandoff` row of the outreach to `replies_submitted`
(with `repliesSubmittedAt`) in the same step that completes the spine, after
the reply transaction commits and only when the ingest recorded a reply, so
a wrong file closes nothing and a re-upload moves no timestamp. A poll
expansion's second row closes with the first: their replies are one upload.
A send nobody replied to cannot be closed by upload (the results upload
refuses an empty file), so the overdue notice stands and the needs-human
alarm drops the row 7 days after `sendAt`; a panel wave's row counts until its
wave closes. `OutreachPanelRepliesService` and `OutreachResultsAdminService`
still stamp the same status for a wave and now match nothing.

**The send is from `organization.owner`**, not `ElectedOffice.userId`. Every
org has exactly one owner, so the lookup is identical for a Serve org and a
Win campaign org and the layer does not have to know which product it is
carrying.

**The last file tells the official.** A staff upload can come in several
files while replies trickle in, so a send is not "done" for the official
until staff tick "This is the last file for this send" in gp-admin. That
upload (`final: true`, committed, Serve only) claims `Outreach.resultsFinalAt`
and, in the same transaction, queues the `serveOutreachResultsReady` job. The
job sends `Serve Outreach - Results Ready` for the org's owner, with `path`
(the priority's results page for a priority send, else the send's What we
heard page) and `peopleCount` (people who replied with words). HubSpot's
lifecycle workflow sends the email and text from that event. The job waits
for Segment to accept the event (`awaitDelivery`; a plain track only queues
it and sends on a timer), so a lost delivery fails the job and pg-boss
retries it, then dead-letters it and pages. The fixed `messageId` keeps a
retry one event downstream. The same claim also puts a `results_ready` card
on the Chief of Staff home: `DashboardCardsService.syncResultsReadyCards`
makes one per text or poll send (keyed on the outreach id) when the card list is
read, for sends whose `resultsFinalAt` is within the last 14 days, linking
to the same path (the card builds it the same way; change both together).
It is not behind the civic panel flag.

**The day a text went out.** Fulfilment sends by hand and can send before
the scheduled day, and nothing reports the real day back. `Outreach.sentOn`
(yyyy-MM-dd, Eastern) holds it, `services/outreachSendDate.service.ts`
writes it, and `scheduledLocalDate` keeps the day the official picked. The
results upload fills it from the file's earliest outbound row
(`fillFromResults`): only on a committed upload, only ever earlier, never
over a day staff set. Staff set it from gp-admin's results page
(`PUT /outreach/admin/results/sms/:id/send-date`), stamped with
`sendDateCorrectedAt`, `sendDateCorrectedBy` and `sendDateCorrectedFrom`.
Readers that put `sentOn` first: the outreach rows and drawer
(`outreachRowDate`), the contact feed's `sentOn` (`sendDaysFor`), the
priority flow's `sentOn` (`sendDays`), the report back's `sentOn`, the
chat's past outreach and proposal cards, the results inbox's `expectedBy`,
and `outreachHasGoneOut`, so a send with a past `sentOn` counts as sent
with no status change. A first reply no longer overrides it. A priority
text's follow-up moves with it while its draw is not due (it stays
`FOLLOW_UP_BUSINESS_DAYS` after the first send, and no sooner than the day
after `roundTwoDrawCutoff`, so staff keep their lead); once its draw is due
it is left alone, since the daily schedule may already have queued it. No
other job is keyed on the day. A send handed to Scale to Win through its
API (`OutreachTextHandoff.handler = api`) whose `sentAt` the sweep has set
(for a first send that is not a panel wave, the sweep also writes `sentOn`
and moves the follow-up itself, in one transaction with `sentAt`)
is shown with that day, in the hand-off's zone, as `senderRecorded`, and
neither staff nor an upload can change it; nothing here calls Scale to Win.
Win texts and other civic panel waves (they record their own send) are
refused. Decision:
`docs/adr/2026-12-15-a-serve-text-records-the-day-it-went-out.md`.

**The civic panel ask rides the same ingest.** Only the managed civic
panel's invite asks people to join: its waves write their rows with
`asksToJoinCivicPanel` set, without the create route, and `createDraft` 400s
any message carrying a JOIN line (`findCivicPanelJoinLine`, every wording in
contracts' `CIVIC_PANEL_JOIN_LINES`), a priority's text included. On ingest, a
JOIN reply (`util/civicPanelJoin.util.ts`) to such a send sets the person's
`civic_panel` status to `member`, and a STOP to any Serve send sets it to
`left`, both through `ContactStatusService` keyed on the reply's message id so
a re-upload is a no-op. A LEAVE reply (`util/civicPanelLeave.util.ts`) to any
Serve send sets a member to `left` the same way without opting them out.
The webapp no longer writes `CIVIC_PANEL_LEAVE_LINE`, since STOP already takes
a member off. A draft written before that still carries it is created with
`offersCivicPanelLeave` (read off the message), and the create 400s the line
on a list that is not panel-only (contracts' `isCivicPanelOnlyList`). Win
sends never write it. Detail in
`src/contacts/AGENTS.md`, "Serve's civic panel".

**Serve SMS has one purpose the other channels do not.** The draft schema
takes contracts' `SERVE_SMS_PURPOSE_VALUES`: the shared Serve list plus
`build_citizens_panel`, the text that introduces the official and their
civic panel. Its `SERVE_SMS_VOICE` structure writes the body only and
never the JOIN ask or the words civic panel, because the managed invite
appends the locked `CIVIC_PANEL_JOIN_LINE` ("Reply JOIN to share your
perspectives.", the opt-out directly under it) and the reply reader honors
only those words. Any other Serve text carrying a JOIN line is refused with
contracts' `CIVIC_PANEL_JOIN_REFUSED_MESSAGE`, which the composer shows
before the create. The
draft route 404s that purpose while `serve-citizen-panels` is off, on top of
the `serve-sms-outreach` gate.

**A report back is a text, not an ask.** `report_back` (contracts'
`REPORT_BACK_PURPOSE`) tells everyone who answered a priority, on texts,
calls or doors, what the official heard and will do next; its voice structure writes themes and
the official's next step from the materials only, and never a JOIN ask. The
draft route 404s it with `serve-citizen-panels` off. The create takes
`reportBackForOutreachId` (404 with the flag off) and stores it on
`Outreach.reportBackForOutreachId`; `assertReportBackTarget` 400s one whose
target is not this office's priority text with its replies in, one carrying a
priority or a check of its own, and one carrying the join line. The column is
the marker: a report back is linked through the send it answers, never to the
priority, so it gets no report back card of its own and stays out of the
priority's pooled themes and results.
One report back goes out each time the priority's read status changes. A new
draft supersedes the unpaid ones before it (`canceledBy:
superseded_report_back`), so only one can reach checkout, and the create and
the checkout refuse once one is past checkout since the priority's latest
report back card was made. The post-purchase claim is serialized per answered send under an advisory
lock: a second draft paid at the same moment (two checkouts opened before
either draft was superseded) is canceled unsent
(`canceledBy: report_back_already_sent`) and refunded the way a
cancel-before-send is; a failed refund is logged and the row keeps its
checkout session for staff.
`OutreachReportBackService` (its own `OutreachReportBackModule`, importing
nothing) is the one read of all this: which priorities have a text with its
replies in (completed, with no effort summary still running), how many people
answered across channels, and whether one has gone out since the read last
changed.

**Opt-out has one definition**, `util/textOptOut.util.ts`, and both products
use it. An unambiguous keyword as a standalone SENTENCE, an ordinary-verb
keyword only as the WHOLE message, or an explicit revocation phrase. It is
deliberately NOT the analysis pipeline's rule (any message whose last word is
"stop"), which reads "the noise from the site needs to stop" as a revocation.
The pipeline's `is_opt_out` flag is a hint, never the source of truth:
producers hand this layer the text and the predicate decides. Both failure
directions are real — a missed opt-out leaves somebody on the next send, and
an invented one silences a constituent org-wide and forever.
