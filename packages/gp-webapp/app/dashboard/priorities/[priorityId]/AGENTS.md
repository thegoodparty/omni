# app/dashboard/priorities/[priorityId]/

One priority, worked forward. The whole detail view is **one conversation for
the life of the priority**, with a persistent rail beside it showing the seven
steps the agent is working through. There are no per-step pages and no "next"
button: the official moves through the work by talking, and the rail is how
they see the whole path rather than only the step they are on.

## Files

| File                                | Role                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `page.tsx`                          | Server component. Loads the priority and its status, passes `hideChatDock`          |
| `components/PriorityWorkspace.tsx`  | The client orchestrator: conversation, rail, live status, cards                     |
| `components/PriorityStatusRail.tsx` | The seven steps, their states, and a step's detail view                             |
| `components/StatusChangeMarker.tsx` | The quiet inline line a status move leaves in the conversation                      |
| `components/ReadStatus.tsx`         | The read strip (phone) and rail block (desktop), behind `serve-citizen-panels`      |
| `components/ReadSignal.tsx`         | The read's Strong, Some or Low signal badge and its info tooltip                    |
| `components/CivicPanelStanding.tsx` | Where the managed civic panel stands, under the read, behind `serve-citizen-panels` |
| `readStatusCopy.ts`                 | Read status copy and links, shared with `results/`                                  |
| `data/statusUpdates.ts`             | The `update_priority_status` merge, mirrored from the server, and the marker diff   |
| `data/statusReplay.ts`              | Replays the transcript's status calls so a reloaded thread shows the same markers   |
| `data/resultsInTurn.ts`             | The hidden results in turn: the answered sends the thread has not heard about       |
| `data/chat-api.ts`                  | `createAgentChatClient('priority_flow', ...)`                                       |
| `data/toolLabels.ts`                | Which tools show a pill, and what it says                                           |

## It is the shared chat kit, not a new one

Everything streaming comes from `app/dashboard/shared/agent-chat` — read its
`AGENTS.md` first. This surface is a wrapper: a client, a `toolLabel` map, the
conversation bootstrap, and an `onEvent` handler. `useStreamingTurn` owns the
loop, the reveal, the idle watchdog and the commit poll.

The cards and the clarify question are widget registry entries from the shared
kit (`shared/agent-chat/cards/cardWidgets.tsx`, `shared/agent-chat/clarifyWidget.tsx`),
because Chief of Staff renders the same ones. `PriorityWorkspace` builds its
registry from them and renders through the shared `TurnBlocks`. The status
marker is the one block that is not a registry entry: what it shows comes from
the replay in state, not from the tool args, so it goes in through
`persistedTurnBlocks`' `surfaceWidget` and a hand-built live instance.

The "Thinking..." shimmer covers the wait before anything paints, and comes
back whenever the agent is working with nothing moving on screen: between tool
calls, and while any widget's arguments stream in (`tool_input_start`, the same
signal the ordinance chat uses). It is named for the widget being written
("Looking up who to contact...", "Preparing your question...") or falls back to
the tool's pill label. It stays off while a pill is shimmering, once a
question card is up, and right after a finding card lands until the next tool
starts, since either can end the turn. Contact,
outreach and list work can take a long while, and without it the chat looked
stalled with text already on screen.

The conversation is anchored, not scoped-per-step: `createConversation` gets a
`priority` anchor and the server returns the one thread for that priority. A
brand-new thread gets one hidden kickoff so the official arrives at a
conversation that has already started; it is filtered out of the transcript on
both send and reload.

Leaving mid-turn aborts the stream, but the server finishes the turn and saves
it. A transcript that loads ending on the official's turn (most often the
kickoff, when someone backs out within seconds) is a reply still being written,
so the workspace shows "Thinking..." and polls `listMessages` until it lands,
on the shared engine's doneless commit-poll budget. It never sends a second
kickoff, which would leave two in the thread.

## The rail moves on what the server stored, never on what the agent asked

1. **`tool_result update_priority_status`** — the tool returns the merged
   status it wrote, and the rail moves mid-turn, while the agent is still
   talking. The marker is `statusChanges(before, stored)`: only what really
   moved. The `tool_call` moves nothing. The server refuses a call outright
   (`{ error }`, nothing written), and drawing from the call put "Done with"
   markers in the chat for steps the rail then showed not started.
2. **`onTurnSettle`** — `fetchPriorityStatus` reads what was actually
   persisted, which also picks up a send putting a check out.

The live status is held in a ref as well as state (`statusRef`), because two
status results can land in one tick and the second's marker is measured from
the first.

A refusal says which steps did not move and why, in words the agent can pass
on (`refusalResult` in gp-api's `PriorityStatusService`), and the prompt
(`STATUS_TOOL_BLOCK`) has it tell the official what the step waits on, never
how the system works.

## A step going backwards is the feature

`stale` means the agent settled a step and then learned something that put it
back in doubt. It is drawn differently from `settled` in the rail, and the
conversation marker says so out loud — `Back to your options`, `What we know
needs another look`. Hiding a backwards move makes the rail look broken, which
is worse than the move itself.

`statusChanges` carries where each step came from, so the marker copy can say
"backwards". A stored patch only says what a step became, so
`replayStatusMarkers` rebuilds the prior state by replaying every status call
in the transcript from an empty status, and diffs each step the same way the
live turn does. The transcript keeps a call's args, not its result, but gp-api
nulls a refused call's args, so every call left to replay is one the server
applied through the same merge. That is why a reloaded thread reads the same
as it did live. Transcripts saved before that nulling can still replay a
refused move.

## Cards are compact, and a card's detail opens over the page

Every card is one row in the stream; see "Cards" in
`shared/agent-chat/AGENTS.md`. The people cards open their detail in the
shared `CardDetailSheetHost`, the same right-side sheet a constituent opens
in on the contacts page and in Chief of Staff; the status rail stays where it
is. `PriorityWorkspace` wraps everything in `CardDetailProvider`, so a panel
opened on the live turn stays open when the turn settles and the persisted
copy of the card replaces it.

Outreach cards never open a panel. A proposal's button opens that channel's
own flow over this conversation (`ProposalFlowsProvider`, mounted here
around the workspace), filled in, and the official finishes it there; the
route never changes. The card carries this priority's id (the widget
context), so the phone banking or social outreach they finish is linked to
the priority and a second completion returns the first. Priorities hands off
to the workflow that owns the job; it does not re-implement it. The agent
counts the audience but does not save it (the card carries the filter), picks
one channel, and says why these people and why that channel in its own
message, so the card never has to.

## A step carries whether its people were asked

`define`, `options`, `method` and `plan` can each carry a check, and none has
to. Before offering one the agent names what the step is missing and matches
it to a source: a fact gets looked up, how it runs comes from staff or groups,
and only what people think, with nothing on hand showing it, earns a check.
A step that settles without one is done; the model otherwise routed every gap
into a texting campaign. When a check is warranted, the agent picks who by the affectedness method in the prompt (`AFFECTEDNESS_BLOCK` in
`gp-api/.../priority-flow/priorityFlow.prompt.ts`, from Samuel's Serve lists
runbook), counts the group without saving it, writes the one question, and offers it as
work already done through `present_outreach_proposal` on whichever channel
those people answer on, door knocking included. Starting a door card opens
the walk on the community input goal with the card's message as the
question (`proposalFlows.tsx`), the way a text opens on its message. A check has two sides,
both always offered: the most affected, and the least affected (exposure
inverted, same gates), each on its own card. Behind `serve-citizen-panels`
every card is side `main`: the round goes to residents across the district.

Behind `serve-citizen-panels` the default is round one instead
(`ROUND_ONE_BLOCK`, "ROUND ONE"): one text card, side `main`, to a random
sample of residents across the district with a cell phone, not reached in
the last 30 days (`notContactedRecently`, `hasCellPhone`).
gp-api's `size_round_one` counts who the text reaches by group and sizes it
so every major group is expected to give at least 3 answers (`sizeRoundOne`;
see the contacts AGENTS.md, "Round 1 sizing"). It carries no
`civicPanelAsk` (only the managed civic panel's invite waves ask people to
join) and is an ordinary proposal card with `sampleSize`. It is
one purchase in two rounds: `roundTwoSize` is the half held for a
follow-up two weeks later, drawn toward the groups heard from least, and
checked by gp-api against the split `size_round_one` made
(`checkFollowUpPart`). Its card reads "Text 2,000 of 58,520: 1,000 now, 1,000
two weeks later" (`proposalSampleLine`), `SmsFlow` forwards it on the create,
the review step quotes both as one count with a Follow-up row
(`SmsReviewStep`), and once paid the read status's `followUp` puts "Follow-up
text to N people on Nov 3" in place of Get answers until it sends. There is no most or least
affected follow-up: more answers come from Get answers (below), aimed at the
groups the read is missing. The handler reads the panel
size per turn (`countCivicPanelMembers`) for the `<priority>` "Civic
panel" line, only with the flag on.

**The managed civic panel.** With the flag on the handler also reads the
civic panel GoodParty builds (`ManagedCivicPanelService.read`, as
`managedCivicPanel`: status, members of goal, the next send day and the
ready week; null for none or stopped; a failed read leaves it out, so the
agent never says there is none). It changes at most daily, so it is read
once per open: `resolveConversation` (the page's `createConversation`)
drops the conversation's entry from an in-memory map on the handler, the
next turn reads it, and later turns reuse it. A failed read and a null are
not kept, so the next turn reads again: the turn after an official sets one
up from here has to see it. The "Civic panel"
line says where it stands. `THEIR CIVIC PANEL ON THIS PRIORITY`
(`buildCivicPanelBlock`) steers by status, and behind the flag a warranted
check is recommended and started, never asked about, with no offer to skip
it (`RECOMMEND_THE_CHECK_RULE`); on Your options it is warranted by default.
Ready: the agent recommends asking the civic panel and presents its card
(one text to its members, `civicPanelMember` and `hasCellPhone`, no sample,
no `civicPanelAsk`), with no choice of paths. Building or paused: it
recommends waiting until it is ready, says how many joined of the goal and
the ready week (paused: that it fills again after Resume invites), and
records the check deferred. None: it says
`PRIORITY_CIVIC_PANEL_LEAD` and runs the Chief of Staff's set up in this
thread, with the same tools (`buildManagedCivicPanelTools`, without reach
the rest) and fixed words: the what it is explanation, the offer, How does
it work?, the invite card, then on approval the same "Done. The first
invites go out ..." line (`MANAGED_PANEL_SET_UP_LINE`), the civic panel
card, and the check deferred to the ready week. Backing out: one line that
nothing was sent, and the step carries on without a check. In none of
these does it offer the round one text or calls and doors; it builds them
only when the official asks.
The page draws the same widgets as the Chief of Staff chat
(`managedPanelWidgetTools`), counts the offer as a question
(`isQuestionTool`), and on the invite's close queues the hidden
`MANAGED_CIVIC_PANEL_SET_UP_MESSAGE` or `MANAGED_CIVIC_PANEL_BACKED_OUT_MESSAGE`
into this thread, hidden on reload like its other app turns, at most one
queued (`queueManagedPanelTurn`: a set up replaces a queued back out). A
failed civic panel read (`managedCivicPanelReadFailed`) never starts the
round one text unasked.
No priority text asks anyone to join, and in every state the agent never
brings joining up in chat (`ROUND_ONE_JOIN_RULE`). Every priority text ends
with the question, then its own last line on how to reply ("Reply YES or
NO."), and the flow adds only the opt-out under it
(`PRIORITY_TEXT_LAYOUT_RULE`).
Exhausted with at least 30 members: asked like ready, with one line that
it is short of its goal, so what they hear may not reflect all of their
place; whether to keep filling it is the official's call. Exhausted under
30: says so, round one is the way in, and its members can still be asked
(`docs/adr/2026-11-23-a-short-civic-panel-can-be-asked.md`). The agent told an official whose civic panel was filling that the
paid round one text was how to build it.

**Nothing is out until the record says so.** `WHAT HAS GONE OUT`
(`SENT_RECORD_BLOCK`, every turn, flag or not): only a side's Set up on, a
`<thread>` line that says sent or scheduled, or `Check out with residents:
yes` count. A card the official opened and closed leaves an unpaid draft,
so the `<thread>` line for a send in `pending_payment`, `draft`,
`canceled`, `denied` or `failed` reads "never sent", never "scheduled", and
`read_past_outreach` says the same. The agent once told an official the
check was out with residents through a text they discarded. Judge case
`no-send-claimed-from-a-card` pins it.

**The civic panel on the page.** `CivicPanelStanding` sits under the read
until it is good (the desktop rail, and the top of the phone's Where this
stands sheet): the civic panel page's title for its status and "82 of 240
residents have joined" (exhausted: "Your civic panel is short of its goal"
and "182 of 240 residents have joined, so what you hear may not reflect all
of {place}."), or once ready the page's ready line naming the
place from `useServePlace` (`civicPanelStanding` in `readStatusCopy.ts`),
linked to the civic panel page. It reads `managedCivicPanelQueryOptions`
once with the page (not on turn settle), and shows nothing for none or
stopped.

The official can take both, one,
or neither, from the cards' own buttons: the agent asks no follow-up question
about them and never rebuilds a card already in the thread, because a second
ask and a second set of cards read as redundant. The check is the ask for its stage. `listen_problem` and
`listen_options` never ask again: they are where the answers to the `define`
and `options` checks land, and with no check on their gate they close on what
the official and the record already show (`isCheckAnswered` reads no check as
nothing to wait on).

A model left alone records the check and moves on without showing it, so the
server holds the order once a check exists, and never forces one.
`update_priority_status` refuses to record `asked` until a card or a question
has gone out in that turn (the priority-flow handler tells it, since tools are
built per turn), and answers a gate settled without one with `checkDue`: say
what is still missing, offer a check only for a gap in what people think, and
otherwise move on. So `asked` means shown, and the rail reads it as waiting on
the official.

Three more holds, because the model also called the official's own agreement
"constituents agreed":

- **Recording `asked` while something was offered stamps `offeredAt` on the
  server** (`mergeStepCheck`'s `offered` argument, which only the server
  passes). Reads heal earlier rows: `parsePriorityStatus` drops an `asked`
  with no `offeredAt`, and any check on a step that is not a gate.
- **`confirmed` and `revised` need evidence.** The side has to have been `out`,
  or shown in an earlier turn (`offeredAt` before the handler's turn
  `startedAt`), and `heard` has to say what constituents said. A check patch
  on a step that is not a gate is refused, and the client merge ignores one.
- **A real send puts a side out, not the agent.** A proposal names the check
  it puts out (`stepId`, `side`), and the create that sends it carries them.
  Once the send is real (the phone list built, the post saved, the text paid
  for, the walk drawn) `PriorityStatusService.recordOutreachSent` moves that side to `out`
  through the same merge, stamping `sentAt` and `sentProposalKey`; a side
  already out on a send keeps it, and a side constituents already answered
  keeps its answer. A deferred or declined side does move: the send is what
  happened. A status write that fails after the send committed is logged,
  and `healSends` puts it out before the next turn reads the status. The
  `<status>` block shows `Set up on <day>` (the day of `sentAt` in the
  office's zone), never "Sent": a paid text is out on its side days before it
  reaches anyone, and the agent reads when it goes out from
  `read_past_outreach` (`scheduledFor`, `sentOn`). The
  proposal tool refuses to offer a sent side again, and the workspace tells
  the agent with one hidden `PROPOSAL_SENT_MARKER` turn (see "Cards" in
  `shared/agent-chat/AGENTS.md`).

Listening is not a gate. The answer lives on the step as `check`
(`PriorityStepCheckSchema` in contracts): `asked`, `out`, `confirmed`,
`revised`, `deferred`, `declined`, with the least-affected side nested as
`check.contrast` with its own state. It is nested rather than a second check
because it is offered, answered and raised together; it has its own state
because the official can take one side and not the other. A check patch may
omit `state` to move only the contrast. A deferral comes back at most
`MAX_CHECK_RAISES` times, and the count is derived (and capped) in
`mergeStepCheck`: recording `deferred` over `deferred` is a raise. It is
shared by the server and `applyStatusUpdate` so the two never count
differently. A malformed check, or contrast, drops on its own, in the stored
status, in a live patch and in the server's tool input, so it never stops the
step itself from moving. The rail prints one line per step,
not one per side (`STEP_CHECK_LABELS`): anything waiting on the official wins,
then anything out, then how the main side landed. Who each side is lives in
the conversation, not the rail.

Chief of Staff reads the same state (current step, next action, checks)
through its priorities context and points into this flow without running it.
When a put-off check's moment arrives it raises it once, in one line, and
records it with `record_check_reminder`, a narrow write in
`PriorityStatusService.recordCheckReminder` that touches only that step's
check and spends the same raise counter, so the two surfaces never nag
separately.

## Reporting back

Behind `serve-citizen-panels`, once a priority text's replies are in (gp-api
`OutreachReportBackService`: the results upload has landed and no summary of
them is still running) and someone has answered, the Chief of Staff home shows
one report back card for the priority ("Show people their voice counted on"
the priority), to everyone who answered on any channel, each counted once. A
new card shows each time the priority's read status changes, and its summary
says where the read stands and what to do. While the priority's own
results card ("Your results are in:" the priority, "N people answered your
question", See what we heard) is open, the report back waits behind it
(gp-api `holdReportBacks`): the official sees what people said before being
asked to tell them. That card leads the home, has Mark done and Ask about
this but no Skip, is never made for a send nobody answered, and opens this
conversation with `?results=` (see "Results in"). The report back card links here with
`?reportBack=<outreachId>`. `page.tsx` reads the param and the workspace sends `reportBackMessage(id)` (contracts,
`REPORT_BACK_MARKER`) as one hidden turn: the opener on a fresh thread instead
of the kickoff, otherwise queued behind any turn in flight, never twice for a
send already in the transcript, and the param is dropped from the address
with `window.history.replaceState`, never `router.replace`: a navigation
re-renders the page under a new search-param key and remounted the workspace
while the open was still settling, which reopened a report back on the error
screen.

The agent (`REPORT_BACK_BLOCK` in `priorityFlow.prompt.ts`) reads the send
with `read_report_back`, walks the official through who it went to, how many
answered and the top themes, asks what they will do next (it never writes a
next step they did not give), drafts the text with themes and counts and no
quote or identifying detail, gets their review, and presents it with
`reportBackForOutreachId`. The handler refuses that card unless its audience
line and count are the ones the read gave, and with anything else about who
gets it. The card's list is everyone the send reached minus opt-outs since
(see `outreach/AGENTS.md`). `<report_backs>` tells the agent, every turn,
which sends are reported back on already, and the Chief of Staff reads the
same list so neither asks what the record answers.

## Results in

Behind `serve-citizen-panels`, answers that land while nobody is in the
thread pick it back up when the official next opens the priority. The thread
last said it was waiting on them, and nothing else starts a turn.

- **When.** On open, once the read status lands: every send in
  `readStatus.answeredOutreachIds` (gp-api: a send on the priority someone
  answered) the transcript has not been told about (`resultsInTurn`). Told
  means a results in turn named it, or a report back on it. The home's
  results card ("Your results are in:" the priority) links here with
  `?results=<outreachId>`, which counts even before the read lists it, and is
  dropped from the address like `?reportBack=`. With no read status (the
  flag off, or the read failed) nothing is sent: the agent would have no
  instructions or tool for it.
- **The turn.** One hidden `resultsInMessage(ids)` (contracts,
  `RESULTS_IN_MARKER`), ending on the ids so a reload sends it once. On a
  fresh thread it opens in place of the kickoff, unless a report back or Get
  answers turn does; otherwise it queues behind any turn in flight, and never
  beside a report back or Get answers turn, which already lead with what was
  heard. Filtered from the
  transcript like the other app turns.
- **The agent** (`RESULTS_IN_BLOCK` in `priorityFlow.prompt.ts`, inside WHAT
  WE HEARD) reads `read_outreach_feedback`, opens with how many answered,
  then the themes, trade-off and signal, and ends on one
  `ask_clarify_question` about what is next, offering back first any work it
  offered while waiting, changed by what was heard. No outreach in that turn.

## A good read

Behind `serve-citizen-panels`, a priority has a good read once every large
group in the district has at least three coded answers on it, pooled
across texts, calls and doors, and the district's floor of answers is met.
gp-api decides it in one place, `groupReadStatus`
(`gp-api/src/priorities/util/priorityGroupRead.util.ts`), returning
`{ answers, needed, groupsHeard, groupsTotal, groupsNext, representativeAnswers, representativeNeeded, good, status, underrepresented, unheard }`. A major group holds
3% or more of the district on age band, tract, gender, or race when
`raceNameable` holds (10 coded answers with a known race, 70% of all); the
pooled `other` never counts.

| `status`               | Label                          | Rule                                                                                                     |
| ---------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `tooEarly`             | Waiting to hear back           | a major group has no coded answer                                                                        |
| `notYetRepresentative` | A few groups need more answers | a major group has fewer than 3, or answers are under the district's `answersNeeded` (the floor)          |
| `representative`       | Every group heard              | none of the above; `good` is exactly this                                                                |
| `enoughAnswers`        | Enough people have answered    | the district could not be read and answers meet `answersNeeded`; `good`, but no claim about who answered |

`gettingClose` ("Still unsure what some groups think") stays in the
contract's enum, so the label maps keep an entry for it, but no read
reports it. The read counts, per group, the people with a coded answer to
the priority (`PriorityAnswer`; yes, no or mixed, not an answer left out, a
person once however many times they answered) against the group's share of
the district's census-reweighted voter-file cells
(`docs/features/civic-panel-rounds.md`). Race is L2's modeled ethnicity
folded as the panel's steering folds it, and counts as a group only when
nameable. `groupsHeard` of `groupsTotal` are the major groups with at least 3 coded
answers; both are 0 when the district could not be read. `groupsNext` is
how many of the rest belong to a group named in `underrepresented` (every
short tract, once `unreachedAreas` is named); absent on older reads, read
as 0. `answers` is the
people heard (the results page's count); `needed` is the larger of the
district's floor (`answersNeeded` of its smallest major group, the target
round 1 is sized to) and `answers` plus the fewest more that could give
every major group 3 (the dimension furthest short). One answer counts in
every dimension, so the groups can all have 3 before the total reaches the
floor; the read is then `notYetRepresentative` with every group heard
(`groupsHeard` equals `groupsTotal`), and the copy says "Need a few more
answers overall" (`READ_STATUS_COPY`). It is a floor, not a promise, and no screen shows it: only analytics
(`answersFloor`) and sizing read it. `representativeAnswers` of
`representativeNeeded` is the district's floor
(at least `answersNeeded` of the smallest major group), and the answers that
count toward a balanced read of it. On each dimension the major groups
share the floor by their part of the district (small groups and the pooled
`other` hold no seats), a major group's answers count up to its share, the
dimension furthest behind sets the count, and it never passes the people
heard. Uncoded answers count toward nothing yet. No screen shows either
count: the official sees the signal and what the read is short of.
`underrepresented` names, in `batchTargets` order (`civicPanelAllocation.util.ts`),
the one or two groups short of three answers, largest share first; every
tract reads as `unreachedAreas` (`underrepresentedGroupName` in contracts:
"people in some parts of your district"). Every name reads whole in a list,
and `joinGroupNames` joins them. `unheard` is the named groups nobody in has
answered yet (for `unreachedAreas`, any of its tracts), so the line can tell
"Still need to hear from" apart from "Need a few more answers from". When the district
cannot be read, `needed` is `answersNeeded()` from contracts (100, enough for
the smallest major group any district can have), enough answers are a good
read labeled "Enough people have answered", never "Every group heard", and
fewer are too early. gp-api computes a read in the background and stores
it, so a new answer shows once its refresh lands, seconds after it is coded
(`gp-api/src/priorities/AGENTS.md`, "The read"). **The official never sees a share**: only the
status, the groups and actions. Both pages fetch the read
in the browser, never in the server render: the workspace calls
`fetchPriorityReadStatus` as it opens, beside the conversation, and the
results page loads its results with `PriorityResultsLoader`.
`PriorityResultsService.readStatuses` serves `GET /v1/priorities/:id/read-status`
(404 with the flag off), `readStatus` on the results response, the
`<priority>` context of the priority flow and the Chief of Staff's
`<priorities>`.

- **The read is a label, not a gate** (`docs/adr/2026-12-14-what-was-heard-shows-at-any-read.md`).
  What was heard is there to read as soon as anyone was asked, so "See
  what we heard" (primary, to the results page) leads, and Get answers
  (outline) is the way to a better read beside it. No seats, bar or answer
  counts: those read as a quota to fill before anything shows.
- **Phone** (below `lg`): a short bar outside the scroll: back, the title on
  one line, and a list button that opens "Where this stands" in the steps
  sheet. Under it the signal (`ReadSignal`), or the status dot before
  there is one, and `READ_STATUS_COPY.statusLine` ("Still need to hear from men",
  "You've heard from every group"), clamped to two lines, then a row with
  See what we heard and Get answers. Before a check is out with residents
  (`readStatus.checkOut`) the line reads "No one asked yet" with no buttons,
  and while a follow-up text is scheduled "Follow-up text to N people on
  Nov 3" stands in for Get answers (`READ_STATUS_COPY.canGetAnswers`).
- **Desktop**: a 56px bar across the chat and the rail holds back and the
  title, so there is no title in the scroll with the flag on. The rail opens
  with the signal, else the status dot and `READ_STATUS_COPY.label`
  ("Waiting to hear back"; "No one asked yet" before a check is out), the
  status line, See what we heard, Get answers, then "Where this
  stands". Before the read status loads the rail falls back to the quiet
  "What we heard" link under the steps.
- **Get answers** queues one hidden `GET_ANSWERS_MESSAGE` turn (contracts,
  `GET_ANSWERS_MARKER`) behind any turn in flight, filtered from the
  transcript like the other app turns. It is a detour that returns: the agent
  proposes the outreach aimed at the groups still missing, a text, calls and
  doors together when more than a text is needed, as cards
  (`GET_ANSWERS_BLOCK` in `priorityFlow.prompt.ts`), never starts the civic
  panel, offers no text while the follow-up is scheduled or after it went
  out, and ends on one line back to the step it was on without changing any
  step. Nothing sends from the button. The results page's Get answers (only
  on results served before `overview`) shows on the same terms and links back with `?getAnswers=1`, which `page.tsx` reads
  and the workspace turns into the same turn once, then drops from the
  address. Because it queues, the button is held only while its own turn is
  queued or streaming, never for other turns, the load or an awaited reply:
  holding it for every open turn made it look disabled while the chat looked
  idle.
- **The signal** is `readStatus.signal`, the results overview's own
  (`gp-api/src/priorities/AGENTS.md`, "The page top"): Strong,
  Some or Low, null under the district's floor of answers or when the
  district could not be read. `ReadSignal` draws it as the theme cards do
  (the same `Badge` tones and info `Tooltip`, `RESULTS_COPY.signalMeaning`).
  No screen here says a read is good or not.
- The read is re-read on every turn settle, since answers land while the
  official is on the page.
- **The agent leads with what was heard, at any read**
  (`docs/adr/2026-12-15-priority-read-is-named-by-its-signal.md`): once
  anyone answered, it reads `read_outreach_feedback` and says the top
  themes (at most three, with how many raised each), the trade-off, and
  last one line naming the signal (`PRIORITY_SIGNAL_LINES`, "Solid signal:
  we've heard from most groups", with the groups to hear from next, or
  `SHORT_CIVIC_PANEL_WARNING`), then stops. `<priority>` carries "Signal:"
  and "Heard enough:" (the read's `good`, for the agent only). It never
  calls a read good or not, and never presses for more answers unprompted;
  Get answers does that. It records a step confirmed or revised only when
  heard enough or on a short civic panel. It never mentions weights, models or counts of answers.
  `<priority>` carries "People who answered: N", so the agent never has to
  infer whether anyone answered. Until the official asks or presses Get
  answers, it sizes no text and presents no outreach card, on any step, and
  the signal is its last line, never its opening.
- **The rail says Results in** like the list's badge: with
  `readStatus.answers` above 0, the step stored `active` before The path
  reads **Results in** in place of Working on it, and a listening step drops
  its Waiting line. The agent moves the step only on its next turn, so the
  answers are the news until then.
- **Parts not reached yet**: a proposal on a priority can carry
  `areaTarget: 'unreached'`. Saving its list sends `unreachedAreaOfPriorityId`
  to `POST /v1/voters/voter-file/filter`, and gp-api draws the area and saves
  it as the list's boundary, named "Not reached yet", which the list's map
  shows and edits like a drawn one. The model never sees coordinates; the
  tool checks its count against the audience inside the area. The Chief of Staff follows the same rule from `<priorities>`
  (`PRIORITY_READ_RULES`). Reporting back to the people a text asked is not
  held back.

## What we heard (`results/`)

`/dashboard/priorities/[priorityId]/results`, titled "What we heard on" the
priority to match each send's own "What we heard" report, and reached from
See what we heard on the rail and phone strip, and from a priority send's
"What we heard" in the outreach drawer, pools every send linked to the
priority (`Outreach.priorityId`) through `GET /v1/priorities/:id/results`
(gp-api `PriorityResultsService`): who answered (with the channels that
brought answers under the count), how many of those people are now civic
panel members, where answers came from, and who you're hearing from
against the district. The response also carries reach and answers per send; the page
does not list sends, since the answered line gives those counts.

The page top reads the response's `overview` (gp-api
`packages/gp-api/src/priorities/AGENTS.md`, "The page top"; rules in
`docs/adr/2026-12-15-priority-results-outcome-rules.md`), in this order:

- **Header**: the title, then `overview.question` (the send's stored
  paraphrase; left out when null), with Download all responses as the
  primary action on the right.
- **Summary**: a card titled Summary above the stats with
  `overview.summary` ("We asked N residents and M answered." and what
  they said, written once per run by gp-api), left out while null.
- **Stats**: the outreach results card (`OutreachResultsCard`, the
  channels' own words): "Based on N people asked", Responded and Opted out,
  each with its share of those asked. A null `optedOut` (calls and doors
  only) leaves the row out, never a placeholder.
- **Outcome** (`results-outcome`): `clear` reads `outcome.headline`, a
  sentence once gp-api has the phrase ("71% want to keep the current waste
  provider"), else the top answer's label; `split` "People are split",
  `not_enough` "Not enough answers yet to call it" with no numbers. Beside
  it the overall `signal` as the theme cards' own badge and info tooltip
  (Strong, Solid or Low signal); a null signal shows no badge, a null
  outcome (themes still being written) no headline. A choice question's
  `answers` follow as a `BarList` of each option's share and count
  ("71% (87)"), on any outcome but `not_enough`; it has no winner styling,
  so a split reads level.
- **Signal line** under the bars (`RESULTS_COPY.signalLine`): strong says
  act on it with confidence; solid says it is enough to act on and who to
  hear from to be more sure, groups then places, each list with an Oxford
  comma, areas of one street joined ("Fulshear Lake Trce (southwest and
  northeast)", from `areaNames`; results served before `areaNames` use the
  labels; the unnamed ones as "N other areas"); low and not enough call it
  real feedback from N residents, worth weighing, and say to grow the civic
  panel to hear from all of the place, with **Grow your civic panel**
  (outline) under it. Only those two show the button up top. No line and
  no button while the outcome is null, and no line before anyone answered.
- **Grow your civic panel card**, under Who you're hearing from, on every
  result with an overview: one centered line (`RESULTS_COPY.growFooter`,
  its strong variant on a strong signal) and the primary button. Both
  buttons open the civic panel page with `?priority=<priorityId>`, which
  focuses that page on the priority's gaps. This page has no Get answers.

The page shows no good-read label: the signal badge is the measure here
(`docs/adr/2026-12-15-priority-results-page-leads-with-the-outcome.md`).
Results served before `overview` existed fall back to "N people have
answered so far" with the channels (`RESULTS_COPY.answeredLine`) and the
read as a line (`results-read-quality`): the status dot and status line,
before a good read "What people said so far may not reflect all of
{place}." (`READ_STATUS_COPY.earlyCaveat`), and Get answers. A read with
`shortCivicPanel` (every send asked a civic panel that ran out of texts,
short of its goal) shows its info `Alert` with the civic panel page's
`shortOfGoal` words and Get answers in its place. Then everything below:
themes, where people answered from, who you're hearing from, and the
Grow your civic panel card.
`Results Viewed` sends `heldBack` false and `themes` always.

- **Behind `serve-citizen-panels`.** The link renders only with the flag on,
  the page reads the flag server-side (`getFlagVariants`) and 404s when off,
  and gp-api 404s the endpoint the same way.
- **Who counts as answering:** a text with `respondedAt`, a call or a knock
  with outcome `answered`. A knock counts toward the walk whose envelope it
  was logged under (`ContactInteractionDoorKnock.outreachId`), never by the
  turf's stops, since a person can sit in two turfs.
- **Who answered, by area** (`WhoAnsweredByArea`, `results/components/WhoAnswered.tsx`):
  a headline naming where most answers came from and the areas furthest
  under their share (`areaHeadline`, `whoAnswered.ts`), the small-sample
  caveat behind an (i) `Tooltip` with `openOnClick`, then the bubble map
  full width with the list under it. `bubbles` is where the
  respondents live, one per tenth-mile cell holding any at its center (a
  cell of one included), never an id or a point, each weighed with its
  part of its half-mile square's unheard residents, plus `people: 0`
  half-mile squares nobody answered in, summed into clusters and never
  drawn, counted in the background and stored by gp-api. `BubbleCanvas`
  (`contacts/citizens-panel/components/BubbleShareMap.tsx`) clusters close
  cells into one bubble with a count that unfolds on zoom or a click, sized
  by respondents and colored by the same buckets as the list
  (`answerReachColor`). `places` is each major tract of the read (an area
  of tracts in a large district) with its share of the district, its coded
  answers and everyone with a coded answer on that dimension (`answers`,
  `answersTotal`), and an optional `label`: the tract's stored name, or
  "Around {name}" for an area. A place with no label reads "A part of
  {place}" (`unnamedTract`), never a number. The list groups places About
  right or more, Heard from a bit less, Heard from much less, Too few
  answers to tell, in that order; a group over 3 rows shows 2 and "Show N
  more". Each row: the name, "N of 48" or "No answers", the resident
  share, and a small chart (tick at the resident share, dot at the answer
  share, the gap shaded). The map's `outline` prop draws the district
  boundary once one exists (DATA-2663); nothing passes it yet. No places
  and no bubbles says it shows up as people reply
  (`docs/adr/2026-12-15-bubbles-cluster-on-tenth-mile-cells.md`,
  `docs/adr/2026-12-15-bubble-clusters-count-unheard-residents.md`).
- **The buckets** (`answerReach`, `contacts/citizens-panel/components/panelCharts.ts`),
  shared by the map, the lists and the petals: expected answers (resident
  share times the dimension's answers) under 2 is gray, too few to tell; a
  gap under 1.5 answers either way is green; else answers under half of
  expected are red, under 85% yellow, else green. Red, yellow and green are
  a deliberate exception to design rule 30, and color is never the only
  signal: every row keeps its label and count. Results served before
  `answers` read counts from shares of `respondents.total`.
- **Who answered, by age, gender and race** (`WhoAnsweredByGroup`): the
  read's own groups (`groups`, gp-api `answerGroups`: age band, gender,
  and race when it may be named; no neighborhoods, no housing) drawn as
  petals (`CivicPanelBloom` with `answers`). A petal's length is answer
  share over resident share, capped at 2x; the dark ring is parity ("Your
  district's share"); its color is its bucket; the center counts everyone
  who answered. The headline names who has not answered yet (else who
  answered well under their share) and who answers leaned toward, each
  dimension's most over its share (`groupHeadline`). Under the flower the
  groups are listed under Age, Gender and Race and ethnicity, each with its
  dot, "N of 48" or "No answers", and resident share. Empty `groups` says
  the figures are not available.
- **Source lines** under each card say the baseline is registered voters
  (L2) while the labels say residents, a known gap accepted for now.
- **Themes are pooled across every send.** "Top themes" reads the
  priority's latest completed `priority`-scope synthesis run (gp-api
  `FeedbackSynthesisService.requestPriorityRun`): text replies, door notes
  and call notes grouped together. Any send on the priority finishing (a
  results upload, a turf's Done, a list's last call) starts a new run that
  replaces the last, so a door walk after a text feeds the same themes.
  `people` counts distinct people. `summarizing` is a run in flight, or
  enough answers for themes (5) with no run completed or failed yet, since a
  send's run starts only after it commits. With themes up it adds "Updating
  with the latest answers."; with none it says "We're reading what people
  said. Themes show up here soon." instead of asking for more answers. Each send's own report keeps its
  own themes and tags; a pooled run tags nothing.
- **Themes are ranked.** gp-api sorts them by `people`, most first, the
  run's own `rank` breaking ties (the run ranks by notes, before
  unconfirmed ones are dropped), and the page numbers them in that order
  with a round "#1" badge (`aria-label` "Rank 1"), the poll synthesis
  card's look on the `info-background` token.
- **Signal.** Each theme's `voices` is `strong` when every group in
  `groups` (the same "who you're hearing from" groups, so no
  neighborhoods) has at least `THEME_VOICES_PER_GROUP` (3) of the theme's
  people, `fair` when at least half do, `thin` when fewer. gp-api counts it
  from the theme's members in the read's cells (`themeVoices` in
  `priorityGroupRead.util.ts`). Absent when the district could not be read,
  and the page then shows no label. The page shows it as a `Badge` on the
  status tokens: Strong signal (`success`), Solid signal (`warning`), Low
  signal (`error`), each `-background` tint with `-dark` text for AA
  contrast. The info button beside it opens a `Tooltip` with `openOnClick`,
  so a tap works on a phone, saying that level in one sentence with the
  place (`RESULTS_COPY.signalMeaning`, `useServePlace`, else "your
  district"). It is the only representativeness
  measure on a theme; nothing shows a share or a range.
- **A theme opens to what people said.** Each theme card is one button
  ("View responses for <theme>") with a trailing chevron, the chat's
  civic panel row pattern. It stretches over the card as an absolute
  overlay rather than wrapping it, so the signal's info button stays a
  sibling on top (`relative z-10`) and a tap on it never opens the theme.
  Opening swaps the page for the poll page's own
  theme view (`outreach/v2/poll/results/PollThemeDetail.tsx`: back to Top
  themes, title, people count, summary) holding
  `results/components/PriorityThemeComments.tsx`, the poll reader's list
  with words only: no name, heart, read mark or details, since the
  response carries none (`GET /v1/priorities/:id/results/themes/:themeId/comments`).
  A door or phone note is labeled "Notes from a conversation", never quoted
  as the resident's own words. Download responses (in the theme) and
  Download all responses (the page's primary action, top right) are plain same-origin links to
  gp-api's CSV of comment and theme, the polls `DownloadResults` pattern.
  Neither fires an event: the poll page's theme view and download fire
  none.

## A check asks a sample, not everyone

A check is a directional read, so the agent proposes a random sample of each
side's audience rather than the whole of it. Texting 58,520 people, about
$2,050, for a read that needs 83 replies is what this exists to stop.
The rules live in the prompt (`buildSamplingBlock` and
`buildReadingRepliesBlock` in `priorityFlow.prompt.ts`). The sizing lines in
them are `buildSampleSizingRules`
(`gp-api/src/chats/general/chat-tools/outreachSampling.prompt.ts`), which the
Chief of Staff shares, and every number is the polls methodology, read from
`outreach/SampleSizing.const.ts` in contracts. Change a number there, never in
a prompt.

- **Text** is sized like a poll: `SAMPLE_TARGET_REPLIES` (83) over the
  office's own reply rate (`replyRate` on `read_past_outreach` rows), or
  `DEFAULT_TEXT_REPLY_RATE` (3%) without one. The agent never does this
  arithmetic: it calls `size_outreach_sample`
  (`gp-api/src/chats/general/chat-tools/sizeOutreachSample.tool.ts`), which
  returns the sample, whether it is the whole audience, and what the sample
  and the whole audience would cost. A widen passes `repliesAlready`. **Phone banking and door
  knocking** are sized by what the official can actually work, and the agent
  says what it chose. Each side gets its own sample.
- **The proposal carries it** (`OutreachProposalSchema` in contracts):
  `count` stays the whole audience; `sampleSize`, `targetResponses`,
  `assumedReplyRate` and `widensOutreachIds` are optional and append-only, so
  cards persisted before them still parse. A `sampleSize` no smaller than
  `count` means the whole audience everywhere: the card, the tool result
  (`wholeAudience`), and the server's draw.
- **The card says it**: `proposalSampleLine` reads "Text 2,767 of 58,520"
  in place of the channel and count, never "at random". The list saved from
  the proposal is drawn as `proposalListSample` (keyed on the proposal, so
  saving it twice draws the same people; see "Random samples" in
  `gp-api/src/peopleDb/AGENTS.md` and `VoterFileFilterSampleMember` in
  `gp-api/src/contacts/AGENTS.md`).
- **A thin read is not an answer.** Short of the polls high-confidence bar
  (`isHighConfidence`: more than 75 replies, or replies from 10% of that
  side's audience) the agent says the read is thin, does not record the
  side confirmed or revised, and offers to widen: a new proposal to the same
  audience with `widensOutreachIds`, whose list leaves out whoever the
  earlier samples drew. A side already sent is otherwise never offered again
  (`checkProposalRefusal`); a widen gets through only when the server finds
  every named send put out that same side of this priority's check
  (`PriorityFlowOutreachService.allPutOutCheck`). A proposal whose audience
  counted nobody is refused outright. Nothing calls a result statistically
  proven; the 3 in 100 who reply choose themselves.

## The agent previews the path before the work

The rail already shows the steps, so once the problem is defined the agent
goes through the steps ahead by those names and says what each would take:
research, staff, constituents, or a workflow it can start here (an outreach
or contact card). The official picks the work as one multi-select question
(`ROUTE_BLOCK` in `priorityFlow.prompt.ts`). Before starting a workflow the
agent names the step it serves and that it was picked, and asks first if it
was not. It previews again when a step goes back or something new changes
what is ahead. Jumping straight into a texting campaign read as the agent
deciding for them.

## What it brings in carries its source

Programs, grants, organizations, contacts, laws and figures the agent finds
outside the conversation are things the official may repeat in public, so the
prompt (`SOURCES_BLOCK` in `priorityFlow.prompt.ts`) asks for the publisher,
the link and how current it is. On a card or a clarify option that goes in
`ChatSource`, whose optional `date` the shared `SourceLine` shows beside the
chip; anywhere else it is one clause in the message. The prompt carries
today's date so the agent can call a source stale. This is guidance, not a
gate. Numbers in prose come from a tool
call or a named source, and a text sample's size from `size_outreach_sample`.

## Research goes on the ordinance finding cards

Peer cities, the current code or program, and whether the office can act are
not written up in prose. They go on the ordinance chat's own cards
(`findingWidgetTools` in `ordinances/components/stepWidgets.tsx`, registered
here unchanged): `present_comparables`, `present_current_law_summary` and
`present_authority_finding`, each with its source line. The priority handler
offers them display-only, with the ordinance schemas, because a priority has
no ordinance to save them to. People to contact go on outside contact cards,
never as a phone number in prose. The model otherwise wrote a long unsourced
"here's the picture" and ended on a phone number.

## How sure it sounds is shared with ordinances

The agent strengthened what officials told it into causal conclusions and
read the law too confidently. The confidence rules live once, in
`gp-api/src/chats/general/services/claimConfidence.ts`, and both the priority
and ordinance prompts include them: `CLAIM_STRENGTH_RULE` (what they said,
what a source shows and what is inferred stay apart; a legal question gets a
likely reading, the provision, what could change it, and the attorney) and
`LEGAL_VALUES_RULE` (no legal figure unless a source read this conversation
gave it). The priority and ordinance handlers also use Chief of
Staff's `professionalAdviceDisclaimer` backstop through `finalizeAssistantText`.
Change the wording there, not in either prompt.

## Cards are keyed, not trusted

A card is a tool call rendered inline through `shared/agent-chat/cards/ChatCardRenderer`.
`proposalKey` is **derived in `shared/agent-chat/cards/toChatCard.ts`, never
read off the model's args**: `mintProposalKey(conversationId, toolCallId)`
from `@goodparty_org/contracts`. Deterministic uuidv5, so the browser and the
server arrive at the same key and the card can resolve the outreach sent
under it, which is how a proposal reads as sent. This needs `toolCallId`,
which the SSE event and the persisted segment both carry; a proposal without
one drops rather than minting a key the server would not agree with.

Args that fail to parse drop the card and leave the turn's prose alone.
`read_past_outreach` is a data read whose args are `{ channel? }`, so it always
takes that path and shows an ordinary pill (its registry entry is
`onParseFailure: 'inline'`); `present_past_outreach` is the presenter that
actually carries a card.

Two cards are about people, and they are not interchangeable:

- `constituents` (`present_constituents`) — contact ids from the office's own
  CRM, resolved live. `present_contacts` is the name it shipped under; the
  tool name is persisted as the tool call's `toolName` in the turn's
  `AgentMessage` parts, so `cardWidgets.tsx` registers both, forever. The card
  `kind` is derived client-side and never stored, so it can be renamed freely.
- `outside_contact` (`present_outside_contact`) — one person or office outside our data, built
  from what the agent researched. Nothing resolves, so it is a snapshot. The
  mailto carries the script as its body, so the email opens written.

## A clarify question is input, not a status write

When a step needs a specific decision, the agent asks it with
`ask_clarify_question` and the shared `ClarifyQuestionWidget`
(`shared/agent-chat/`) renders the options inline. Answering sends the label
back as an **ordinary user turn**, so it reads back as the official's own
message and the agent decides for itself whether it settles anything and calls
`update_priority_status`. The widget is deliberately not coupled to the seven
steps.

Only the question still waiting on an answer takes input. `activeClarifyId`
walks the transcript backwards and stops at the first user turn, so anything
said after a question locks it. There is no separate answer record: the next
thing the official said is the answer (`clarifyAnswerById`), so a question
answered in an earlier session reloads with that choice checked, or with a
written-in answer shown as written. The widget always adds its own "Or write your
own..." option, which is the bail-out back to free chat, so the agent never
writes one.

The widget shows its own question, so the agent never writes it as chat text
and never ends a message with an either/or in prose (a "Yes" back to "this, or
that?" answers nothing). The prompt says so, and the shared `turnBlocks`
backstops it: a question closing the text right above the widget is dropped
(see `shared/agent-chat/AGENTS.md`).

A question where more than one answer can be true sets `multiSelect`. The
options step always does: each option is a checkbox with its tradeoff as the
rationale, never a list in prose. The answer is one line of the chosen labels
("A and B"), and a reload checks that set again. The format lives in
`shared/agent-chat/AGENTS.md`.

## The chat dock is off here

`DashboardLayout` mounts the Chief of Staff bar at the bottom of every
dashboard page. This page is itself one chat, so it passes `hideChatDock` —
two composers stacked on one screen is the bug that flag exists for. Door
knocking's walk is the other case.

## Narrow screens

The rail is an `aside` from `lg` up. Below that it collapses into a sheet
opened from a button in the page header, next to the title (with the flag
on, the list button in the phone bar; see "A good read") — not a fixed
bottom affordance, which would fight the composer. A card's detail follows
the same split, and `useIsMobile` (the `lg` boundary) decides which of the two
mounts the detail, since only one may hold the portal target.
