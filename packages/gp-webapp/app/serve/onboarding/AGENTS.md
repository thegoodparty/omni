# Serve onboarding

The elected-official onboarding at `/serve/onboarding`. One stepper, one
progress bar; the step set and order live in `serveOnboardingConfig.ts`.

| File                                  | What                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------- |
| `ServeOnboardingFlow.tsx`             | The flow: load, resume, Continue/Back, saves, completion               |
| `serveOnboardingConfig.ts`            | Step ids, per-branch order, resume rules, all copy                     |
| `serveOnboardingAnalytics.ts`         | Step events (`Viewed`/`Completed` where a step has them)               |
| `districtStory/districtDots.ts`       | Pure dot model: real points to ~640 dots, the stand-in map, the picks  |
| `districtStory/DistrictStoryMap.tsx`  | The one SVG map and its modes and motion                               |
| `districtStory/DistrictBasemap.tsx`   | The street tiles behind a real district's dots                         |
| `districtStory/DistrictStoryStep.tsx` | The story steps' data, copy and layout                                 |
| `warmWelcome/WarmWelcomeFlow.tsx`     | The warm welcome: who gets it, its data, checkpoints, saves and Done   |
| `warmWelcome/warmWelcomeConfig.ts`    | Its step ids, which steps are in the flow, office wording, all copy    |
| `warmWelcome/WarmWelcomeShell.tsx`    | Its frame: breadcrumb, stage, Back, and the footer's docked buttons    |
| `warmWelcome/WelcomeWait.tsx`         | What shows while the welcome loads: its background, nothing on it      |
| `warmWelcome/welcomeBackdrop.ts`      | The same background, put up on "I won" and kept across the page change |
| `warmWelcome/warmWelcome.css`         | The design's own stylesheet, scoped under `.ww`                        |
| `warmWelcome/parts.tsx`               | The one raw `<button>` (`Tap`), `Btn`, the foil logo                   |
| `warmWelcome/Reveal.tsx`              | Word-by-word reveal, rise, and the handoff between a step's states     |
| `warmWelcome/firstMeeting.ts`         | The first meeting, the date sentence's values, and the calendar links  |
| `warmWelcome/DateSentence.tsx`        | "January 7th at 7:00 pm": three words, three menus, sheets on phones   |
| `warmWelcome/maps.tsx`                | The meeting card's thumbnail and the residents map (maplibre)          |
| `warmWelcome/voiceTour.ts`            | The camera that flies between resident comments                        |
| `warmWelcome/Ocean.tsx`, `Sky.tsx`    | The bubble ocean behind the ask, the flying texts on "All set"         |
| `warmWelcome/panelDays.ts`            | The days the first Civic Panel invites can go out                      |
| `warmWelcome/confetti.ts`             | Its confetti: rigid bodies that pour, pile up and pop                  |

## Step order

Branches: `prefill` (office/term came from sales or BallotReady, checked on
the `confirm` hub) and `net-new` (`office` then `term-dates`).

- Flag off: welcome, inOffice, party, confirm | office + term-dates,
  pledge.
- `serve-citizen-panels` on: after the term, the district story
  (`story-represent`, `story-loudest`, `story-sample`, `story-grow`), then
  `priorities`, then `pledge` (button "Meet your Chief of Staff", lands on the
  Chief of Staff home). Completion goes through
  `/post-auth-redirect?next=...&org=eo-<id>`; `org` names the office just
  finished so a user with several lands in it, not the first on the list.

## The warm welcome

The onboarding someone sees right after they win, from Olly Farshi's design
(product-os, `docs/prototypes/serve-warm-welcome`). It sits behind the
`serve-warm-welcome` flag (`serveWarmWelcomeFlag.ts`), read in the webapp
only. `ServeOnboardingFlow` renders `WarmWelcomeGate`. With the flag off the
gate hands everyone the stepper below and reads nothing of its own, so
Serve onboarding is what it was before the welcome. With it on, the gate
opens the welcome for an office that came from a win (`campaignId`), is
unfinished, and has a party that is not a major one (its own, else the
campaign's); every other office gets the stepper (`isWarmWelcomeOffice`).
The welcome has no party step, which is why a major party or no party keeps
the stepper.

gp-api reads no flag for any of this. What it does differently for the
welcome hangs on the welcome's own data: the `warm-recap` step its Done
stores, a stated first meeting, a saved Civic Panel plan, a focus pick. A
winner who started the welcome and then lost the flag has a `warm-*`
checkpoint the stepper does not know, so the stepper starts them from what
is on the office.

**It is the design's own look, not the styleguide's.** `warmWelcome.css` is
the prototype's stylesheet carried over rule for rule and scoped under
`.ww`, with its class names (three are respelled because Tailwind owns the
originals: `.ol`, `.locked`, `.hring`). Colors, sizes and timings are the
design's. Every control is `Tap` in `parts.tsx`, the flow's one raw
`<button>`; do not swap in styleguide Buttons, Popovers or Calendars here.
The handwritten folder name and its label use two fonts loaded only by
`app/serve/onboarding/layout.tsx`.

Steps, in order: `warm-won`, `warm-meeting`, `warm-briefing`,
`warm-priorities`, `warm-residents`, `warm-recap`. A step with nothing to
show leaves the flow and the breadcrumb (`warmWelcomeSteps`). Priorities
comes before Residents (Olly Farshi, Dec 10: "we get them to choose a
priority, and then we can kind of reflect that in some of the copy around
residence"), which is how the Civic Panel ask can name their focus.

**Residents goes first when the Priorities cards are not ready** (Olly
Farshi, Dec 11, asked whether to build it after a demo where the search was
late and the step left by itself: "Yes built that"). A move that would land on Priorities while it
would open on "Finding issues in your community" (no cards yet, or cards the
search has not rated, with the search still running) lands on Residents
instead (`landing` in `WarmWelcomeFlow.tsx`), and the visit keeps that order:
the breadcrumb, Back, the checkpoints and a reload all follow it
(`warmWelcomeSteps`' `residentsFirst`; `visitOrder.ts` keeps it in
`sessionStorage`, since a checkpoint is a step id and cannot say which came
first, so another browser resumes in the usual order). Cards ready on
arrival, or no Residents step in the flow, and nothing changes. In that
order:

- The cards are read every two seconds for as long as Residents is on show,
  past `FOCUS_POLL_LIMIT_MS`, and that limit no longer takes Priorities out
  of a flow that has a Residents step.
- After Residents, Priorities comes next if there are cards, shown at once
  as they are: a card not rated yet shows its title alone and its facts fold
  in if they land. With no cards the visit goes on to the Recap, and a card
  that lands after that does not bring the step back. Nobody sees the
  waiting line after Residents, except on a reload on Priorities before its
  first read.
- "One last thing" opens Priorities, the last of the two, and Residents
  opens straight on its first part. When no cards come, Residents was last
  and nothing played it: that is not known when Residents opens.
- The Civic Panel ask names no focus, since none is picked yet. Opened again
  from the Recap after the pick, it names it, and going on from there
  returns to the Recap, not through Priorities again.

- **You won**: the people who voted for them (`votesReceived` on the office
  read, from the campaign), counted up in red, then the label and number
  change in place to the people they now serve (`districtPopulation`). No
  vote count on file shows the one number; neither leaves the card out.
  With both numbers the step takes about six seconds from appearing to its
  button (Olly Farshi, Dec 10: "Let's try shortening to 6 seconds."); the
  first number holds for a second before it changes. The timings are the
  constants at the top of `WonStep.tsx`.
  A number wider than 78% of the room inside its card is shrunk to that
  share (Olly Farshi, Dec 9, on a district of over two million: "those
  numbers are running right to the edge of the container"), so seven digits
  keep clear space on both sides on a desktop and on a phone. The size is
  worked out from the final value before its zeros arrive and never changes
  while it counts (`fittedSize` in `WonStep.tsx`).
  The headline names the winner unless the name takes it past three lines
  or off the side of the screen, measured as laid out (`lineCount.ts`);
  then it is the line for a winner with no first name.
- **First meeting**: the first row of `GET /v1/meetings` still ahead
  (`firstMeetingFrom`). They confirm it (then a card with six calendar
  links built in the browser), change it in the date sentence, or say they
  don't know yet. A changed date is saved (`PUT /v1/meetings/first-meeting`),
  so gp-api briefs that meeting; it comes back with `source: 'official'`.
  The card's small map is the address looked up with Geoapify on the map
  key. No meeting found, and this step and the next leave the flow.
- **Meeting Briefing**: "should be ready around 2 days before your
  meeting". No day is promised: gp-api starts three days out and then needs
  the agenda to be published. "Remind me" saves
  `briefingTextReminder: true`; HubSpot sends the one text off the
  briefing-ready event. Left out after "I don't know yet".
- **Priorities**: `GET /v1/priorities/onboarding/focus` (the search behind
  it is started when the flow opens). The cards with Resident interest and
  Time to first win. A card is its title, a rule, then two
  equal cells with the label above its value, all in Open Sans (Olly
  Farshi, Dec 8). Each value leads with a small meter, decoration only
  (`aria-hidden`; the word is what is read out): three rising bars filled
  to the level of interest (`.m-interest`), and three dots filled to how
  long the first win takes, in the value's own color (`.m-time`). Picking
  one brings up a verdict
  (`focusVerdict`) and "Start with this", which saves
  `PUT /v1/priorities/onboarding/focus`. gp-api keeps what was shown and
  what was picked. The verdict's box keeps one height whichever card is
  picked (Olly Farshi, Dec 9: the page must not jump): it holds every
  verdict unseen in the same grid cell (`FOCUS_VERDICTS`, drawn from data
  attributes so nothing is read out), so it is as tall as the longest at
  any width, and a shorter verdict sits centered in it.

  A title is shown in full, however long (gp-api allows 120 characters):
  never cut, never shrunk (Olly Farshi, Dec 9). Three across (from 960px)
  the cards share two grid rows (`subgrid`), so the title row is as tall as
  the longest title and the rule and the two facts line up across the
  cards. Below that the cards stack and each is as tall as its own title.
  The gap between the title and the facts is the facts' own padding, so a
  card with no facts yet has none.

  **The two facts are a search's rating, and nothing stands in for one**
  (Olly Farshi, Nov 30). A card gp-api has not rated comes back with both
  facts null. `useShownFocus` (`focusCards.ts`) decides what is on screen:
  the cards are read again while the search runs and once more when the step
  comes on show, and the step says "Finding issues in your community" until
  every card is rated. That wait is on this step only where the flow has no
  Residents step to go first (above); there, a search still running with no
  cards after 180 seconds (`FOCUS_POLL_LIMIT_MS`) takes the step out and the
  flow moves on by itself. After 20 seconds on screen (`FOCUS_WAIT_LIMIT_MS`,
  `focusTiming.ts`) it shows the cards with titles only, and a pick's
  verdict claims nothing ("Good choice. We'll help you work toward it.").
  A rating that lands later folds into the cards; a value on screen never
  changes, the cards on screen stay the same cards, and the verdict someone
  is reading is not rewritten. The save sends `ratedKeys` for the cards
  that had facts on screen. First Focus Completed still sends null for an
  unrated pick. Each sourced selectable card carries the small linked source
  popup at its top right. Its rating values stay on the card like any other
  rated card; the verdict holds only the recommendation. No icon appears on
  an unsourced estimate. Saved
  picks keep their original citations. The option list still displays
  ratings from older runs that do not have Web Answer citations.

- **Residents**: opens on a tease, "One last thing" and three dots, held
  for about three seconds before the step's first part: the map, or the ask
  where the district has no comments. The tease plays when they arrive from
  the step before or reload on this one (`startAt: 'open'`), never for
  someone who comes back from the Recap, by Back or by its chevron. It
  opens whichever of Priorities and Residents comes last, so in a visit that
  put Residents first it plays on Priorities instead (`tease` on
  `PrioritiesStep`), under the same rule.
  `GET /v1/resident-voices` (at most six comments; empty where the
  district has none or the read fails) drives a map that flies between
  them, zones never pins. Under the map, "*Comment synthesized from real
  data in similar locations" speaks for the one comment on screen (Olly
  Farshi, Dec 17: "it's per comment"). `VoicesMap` tells the step when
  (`onSynthesized`): the note fades in with a synthesized comment's card,
  fades out as the card drops for a real one, and stays put between two
  synthesized ones, so it never blinks. Faded out it keeps its line
  (`.mapnote.off`), so nothing under it moves, and it is not rendered at
  all where no comment in the set is synthesized. These are "synthesized
  data", never "written examples".
  Then the Civic Panel: the ask and the Recap's row always say 100
  residents (`WELCOME_PANEL_RESIDENTS`; Olly Farshi, Dec 11: "it should
  always be we can have 100 (wherever) residents"), whatever goal the
  district's panel is sized to, which the welcome does not show. That goal
  is unchanged and is what the Civic Panel page and the home count toward.
  `GET /v1/contacts/civic-panel` is still read, only to learn whether a
  panel can be offered. In one more sentence before its question the ask
  names the focus they saved on Priorities ("Your first one could be
  about the flyering rule."). That sentence takes only the focus's phrase,
  the one that completes "We'll help you make progress on \_\_\_.", never its
  title, which does not read after "about". gp-api answers the title where a
  card has no phrase (one the search has not rated), so a `recapLine` equal
  to the saved title or to the picked card's title is no phrase
  (`focusPhrase` in `WarmWelcomeFlow.tsx`; a priority reused for the pick
  can carry an older title than its card) and the sentence is left out, as
  it is with no saved pick. The phrase is the one the save answered with,
  and the ask keeps the focus it opened with, so a rating or a saved pick
  that is read while they are on it changes nothing on screen. With the sentence the buttons arrive 600ms later, so
  they still come last. The invite is the Civic Panel page's
  own text (Olly Farshi, Dec 10: "let's go with Brian's invite text"):
  `inviteChunk` calls `managedInviteDraft` and the flow saves it through
  `composeManagedInvite`, as that page does, so there is one invite and one
  place to change it. The greeting is locked, everything after it up to the
  two locked reply lines is theirs to change, the day is one of
  `sendOptions`, and "Set it up" posts
  `/v1/contacts/civic-panel/managed` with its own `consentVersion`. The
  welcome adds one thing to that text: "-elect" after the office, dropped
  from an invite sent on or after their first day in office. The first name
  in the greeting is a pill (`FirstName` in `ResidentsStep.tsx`; Olly
  Farshi, Dec 10, after a reviewer asked who "David" was). Four sample
  names (`SAMPLE_FIRST_NAMES`) change in place every 2.2 seconds, stacked
  in one grid cell so the pill is as wide as the widest and the sentence
  never moves, and the contact at the top of the Messages card changes with
  them. Each change is one move of a slot machine (Olly Farshi, Dec 10:
  "just like one move of a slot machine"): the name on show fades as it
  drops while the next fades in from above, clipped to the pill (`.roll`).
  The contact's gray circle stays and its letter makes the same move; the
  name under it fades out and in. A tap opens "Each resident sees their own first name." and holds the
  name; a tap elsewhere or Escape closes it. The tap never starts editing,
  and while editing the greeting dims by color, not opacity, so the
  explanation inside it stays full strength. Reduced motion shows "First
  name" and nothing changes. The sample names are for display only: what is
  saved carries `{{first_name}}`. Invites
  cannot be scheduled more than 30 days out, so "After I'm sworn in" beyond
  that is saved as a plan (`PUT .../managed/plan`), not an approval; the
  dashboard's `CivicPanelPlanConfirm` asks them to confirm once the day is
  within reach, and that confirmation is the approval. The day screen has
  no button back to the text: the footer's Back returns to it, and Back
  from the text leaves the step (a step hands the footer its own Back as
  `useDock`'s fourth argument). The last day card is "Another day": picking
  it folds open, under the cards, one date with an earlier and a later
  arrow (Olly Farshi, Dec 9, on the browser's date field it replaces:
  "needlessly complex. And sort of ugly."). It opens on the first weekday
  after the Tuesday or Thursday on offer (`anotherDayStart`), moves a
  weekday at a time (`stepWeekday`), and an arrow is disabled where the next
  day fails `canSendOn`, so a weekend, a past day or a day past the limit
  cannot be chosen. A day is always showing, so "Set it up" is there as soon
  as the card is picked, and the card's second line is that day until
  another card is picked. The date is a polite live region; the folded pill
  is `inert`. The confirmation reads "All set." Both
  reads sit behind `serve-citizen-panels` in gp-api; where they 404, the
  panel is not offered and its recap row is left out. A panel already
  being built skips the ask. A click anywhere on the invite bubble starts
  editing, not only on its letters: the editable words are an inline span,
  so the blank line between its paragraphs and the space beside a short
  line belong to the bubble. The caret goes where they clicked when that is
  in the part they can change, else to its end. While editing, the bubble's
  tail fades out so the outline is whole. The day cards keep their
  four-across width and center as a row, so three of them (no day in office
  to offer) sit in the middle. They are sized from the row, never the
  viewport (a scrollbar or a notch takes room `100vw` does not know about);
  a column in this flow is only as wide as its contents, so the day
  screen's column (`.ls-when`) takes the full width to make that share
  definite.
- **Recap**: three rows (the briefing, the focus, the Civic Panel), then
  Done. A skipped panel's row carries a chevron back to the ask.

**Done is the completion save**: `PUT /v1/elected-office/:id` with the
party, `onboardingCompletedAt` and `onboardingStep: 'warm-recap'`. It sends
no `pledgedAt` and no term dates: the welcome never sets a term (a first
meeting is not the start of one), and gp-api lets a win office finish
without when the save carries `warm-recap`.

**How Done leaves** (Olly Farshi, Dec 8: "We don't fade to black. It's not
a movie."). On the press everything on screen fades out where it is in
240ms (`--s-end`): the step, what is in the header and footer, and the
confetti. In the same 240ms the stage's gradient comes up over the whole
frame (`.wash`, the last thing in the shell), so the white header and
footer bands go too and what is left is that gradient from edge to edge
(Olly Farshi, Dec 9: "get rid of the white bars"). It is the gradient
alone, as in the design: the stage's two drifting tints end under it.
Nothing slides and the frame keeps its size. The save runs under the fade; if it fails, the screen
fades back with the error. Then the page changes straight to
`/dashboard/chief-of-staff`, a full page load with the office's organization
selected by the welcome itself, so the spinner page at
`/post-auth-redirect` never shows. The browser keeps the welcome's empty
frame on screen until home paints, so a slow home is the welcome's own
gradient and nothing else. Reduced motion skips the fade. The confetti
script sets the canvas's own opacity, which is why its fade
(`ConfettiLayer`'s `leaving`) is `!important`. From the next day the
dashboard's term-dates prompt asks every winner who finished here to add
their term, or to confirm the one BallotReady prefilled (`termConfirmed`).

**The wait before the welcome is the welcome's own background, never a
spinner** (Olly Farshi, Dec 9: "do we even need the spinner? Can we just go
straight to it?"). Creating the office, saving the win, switching
organization and loading this page take real time; none of it looks like
loading. Three pieces draw the same gradient (`WELCOME_BACKGROUND`, the
stage's base):

- `showWelcomeBackdrop` (`welcomeBackdrop.ts`) appends one element to
  `document.body` on the "I won" press (the page, the chat, the Home card)
  and fades it in over everything in 240ms. It is plain DOM, not React, so
  it survives the route change and the remount an organization switch
  causes. The shell's mount fades it out; so do the stepper opening instead
  and a failed handoff, and it takes itself down after 20 seconds.
- `WelcomeWait` is what `/serve/onboarding` renders until the shell mounts:
  the page's Suspense fallback, the gate's wait for the flag and the
  office, and the flow's wait for its first data. `page.tsx` works out
  `opensWelcome` on the server (the flag, and `isWarmWelcomeOffice` on the
  office it found), so a reload starts on the background too. Everyone the
  welcome does not open for keeps the stepper's spinner.
- The shell opens with its header and footer closed, so its first frame is
  that gradient full screen. The stage's two drifting tints fade in
  (`ww-tintin`), which is why nothing changes on screen when the shell takes
  over from the wait.

You won's entrance starts when the data is ready. `warm-welcome.spec.ts`
records what shows from the press to the welcome, and on the reload, and
fails on a spinner, a skeleton or another screen's heading.

Each forward move writes its step id to `onboardingStep` behind the move.
gp-api's `SERVE_ONBOARDING_STEPS` lists the `warm-*` ids; a checkpoint the
warm welcome does not know (the stepper's `confirm`) starts at the win.

Motion follows the design's rule that nothing snaps: `Words` and `Rise`
bring content in with buttons last, steps slide sideways, states inside a
step hand off vertically (`useHandoff`), the frame slides open,
and reduced motion shows every end state at once. A step names its footer
buttons with `useDock(id, delay, actions)`. A button beside the primary is
always `kind: 'outline'`: a white pill with a dark border, on a phone too
(Olly Farshi, Dec 9). Back is the only ghost, and nothing in the footer is
a link. Confetti is Matter.js rigid
bodies on one canvas (`ConfettiLayer`), cleared whenever the step changes;
`matter-js` and `maplibre-gl` load on first use. Pieces pile up on the
footer's top edge only where there is room: the Priorities pop passes its
cards to `burst`, and when they end less than 56px above the footer (a
phone) the pieces fall away behind the footer instead of piling against the
last card.

Events: one Viewed / Completed pair per step (`WARM_WELCOME_EVENTS`: You
Won, First Meeting, Meeting Briefing, First Focus, Residents, Recap).
Completed carries: `hasPopulation`, `hasVotes`; `meetingAnswer`,
`calendar`; `textReminder`; `civicPanel` (set_up, planned, skipped,
unavailable), `sawComments`, `editedInvite`, `firstSendChoice`; `shown`,
`kind`, `focusKind`, `residentInterest`, `firstWin`.

## Ever-Pro winners (the Win to Serve handoff)

A candidate whose campaign was ever Pro (`campaignWasEverPro` in
`@goodparty_org/contracts`) who wins (`app/dashboard/election-result/`) gets an office
created from the campaign org: `campaignId` set, the campaign's position on
the new `eo-<id>` org, its party mapped to Serve's values when it has one,
an `onboardingStep` of `confirm`, and no `onboardingCompletedAt` or term
dates. With `serve-warm-welcome` on and a party that is not a major one it
opens the warm welcome above, and "I won" goes straight to it: the election
result page creates the office and saves the win on that press and skips its
own celebration and "Get ready to serve" step, since the welcome opens on
You won (`app/dashboard/election-result/AGENTS.md`). Otherwise the stepper resolves the prefill branch and lands on the
term step (then `confirm`), or straight on `confirm` once dates are known;
with no party it starts at `party`. The pledge stamps it like any other
office.
What a win knows is filled in, and its steps still show:

- **Party**: the campaign's party (`winParty.ts`, reading `details.party`,
  or `otherParty` when that is empty or "Other") goes onto the office, and
  the flow falls back to reading the campaign when the office has none. A
  major party is carried too, so the party step shows it selected and
  blocked; a major party never counts as answered on resume, so that step
  can't be skipped.
- **Term**: gp-api fills the dates from the winner's own BallotReady
  office-holder record for the seat (`WinTermService`: same position, the
  user's first and last name, full dates not yet past), and drops them if
  they collide with an office the user already holds. Nothing is derived
  from the election date and a term length; without a record the term step
  asks.

A winner who already holds a lead's term-less office with no campaign (a
magic link, or Serve onboarding started and left) gets that office linked
instead: gp-api's `create()` sets `campaignId` on it and keeps its own party
and checkpoint, filling them from the win only when empty. Any other office
the winner holds, finished or not, is left alone and the win gets a new one;
a repeated win returns the office already linked to that campaign. The flow
finishes that office by id (`PUT /v1/elected-office/:id`).

Sign-in routing is unchanged and lands a winner on the dashboard;
`DashboardLayout` sends a winner holding a `campaignId` office whose
campaign was ever Pro (`campaignWasEverPro` on `GET /v1/elected-office/mine`,
the contracts helper of the same name: `isPro`, or `details.isProUpdatedAt`,
`subscriptionId` or `subscriptionCanceledAt` set) and with no `onboardingCompletedAt`, to
`/serve/onboarding`, every time, until the pledge (never from `/serve/*` or
`/dashboard/election-result*`).
A never-Pro winner's unfinished office leaves them on the Win dashboard:
Serve opens to everyone else a group at a time. Every win, from any source,
has such an office (gp-api creates it dormant: no Serve jobs until the
pledge, which starts them), so staff let a winner in by sending them here. gp-api answers ever Pro because
the active org can be the office's `eo-*` org, where `useCampaign` is null. The page
guard prefers an unfinished win office (`campaignId` set) over a finished
one, so someone who already serves and wins another seat lands on the new
seat; a stray unfinished lead office does not pull a finished official away
from the chief of staff. The `/dashboard` exemption from the election-result
redirect holds only where the campaign manager chat mounts (a Win org, dock
not hidden). An impersonating
admin can leave the warm welcome from the top bar's `Admin: skip` link, which
sets the election-result dismissal flag and returns to `/dashboard` without
changing the account.

Every step change (and the end of loading) scrolls the window to the top, so
each step, the pledge included, opens with its headline in view. The window is
the only scroller around a step.

The office picker (`ServeOfficePicker`) lists the seats on file for the zip, not
the races ahead of it: one `races-by-year` call with `timeframe: 'all'` (no date
bound), collapsed to one row per position, so a seat whose next race is years
out or not published yet still shows (ENG-11637). Each row is labelled with its
last general election (`Last elected: Nov 8, 2022`), which tells apart cohort
twins with the same name. Primaries and runoffs are not when an official was
elected, so they never set the date.

Each story step has its own `Viewed` / `Completed` pair, named for what it
tells the official (`SERVE_STORY_EVENTS`: You Represent, Hear From The Loudest
Voices, Where Your Community Stands, Build And Grow Your List), and
`priorities` fires Priorities Viewed (once its list has loaded or failed,
with `loadMs` from entering the step) and Completed with shown and selected
counts. Priorities Errored fires each time the list lands on an error:
`reason` search_failed (either Try again state) or none_found, and
`retried` once Try again was pressed.

The earlier steps complete with what was picked: Welcome Completed
(`branch` net_new or prefill), Office Status Completed (`officeStatus`
elected, campaigning or testing, on both paths), Party Designation Completed
(`party`), Office Completed (`officesFound` in the picker's list,
`officeLevel` city, county, state or other from BallotReady's level, and
`usedFilter` when a name search or pill narrowed it) and Term Dates
Completed (`termYears`, rounded).

The term-date pickers block the user's other offices' terms
(`buildDisabledRanges`). An office with no start date blocks nothing, as
gp-api's `dateRangesOverlap` treats it; one with a start and no end blocks
from its start on. The end picker opens on the start date's month.

Every Continue writes the step id to `ElectedOffice.onboardingStep`. gp-api
validates it against `SERVE_ONBOARDING_STEPS`
(`gp-api/src/electedOffice/schemas/electedOffice.schema.ts`); a new step id
must be added there in the same change, or its checkpoint PUT 400s. A
checkpoint from the other flag state is not in the step list and resumes at
the data-derived step. Story steps navigate first and save the checkpoint
behind, so the save never holds the motion.

The priorities step's issues come from `POST /v1/community-issues/onboarding`,
started as soon as the office is on the org. gp-api queues the paid search and
answers before it runs, so that call returning tells the step nothing about
whether issues exist. The step waits 10 seconds for it, then reads
`GET /v1/priorities/onboarding` once and polls it every 4 seconds for up to 180
(web research and its structured extraction are capped at 120 seconds). A failed start retries once on
its own. That read is also where the step learns whether the search is over:
the queue is the only thing that knows, so every read's `searchPending` sets
`starterSearchPending` (true on a start, cleared when the job is gone from the
queue) and no local window decides. Because the first read lands before the
queued search can have written anything, an empty list while `searchPending`
is true is the search still running, not nothing found, however long the job
waits. So the step has four list states. "Finding issues in your community"
while the list loads or the search is still out (Continue stays available, so
nobody is held on the step), "We couldn't load issues for your area" with Try
again when the search failed twice (Other and skip stay available), the
"couldn't find issues" empty line once the queue reports the search over with
nothing (the only state that fires Priorities Errored `none_found`), and the
list itself. Priorities Viewed waits for the search to settle too, so `loadMs`
measures the real wait.

A sourced issue's card carries one small `SourceInfo` mark at its top right, outside
the label that is the card's selection control, so opening the sources never picks
the issue. The card reserves that corner (`pr-14` on the label) so a long title
wraps under the mark rather than colliding with it on a phone. The mark is the
same click/keyboard popover every other source mark uses (it never opens on
hover), and a card the search did not cite has none. On the warm welcome's Focus cards the same mark
sits at the top right of each sourced option, in a sibling slot next to the
radio card (`.pksrc` in `.pkslot`), so opening sources never changes the pick;
its rating values remain in the selected card's verdict and an unsourced
estimate shows no icon.

## The district story

- **Population** is `districtPopulation` (2020 census) from
  `GET /v1/onboarding/contacts/stats` (`onboardingDistrictStatsQueryOptions`,
  shared with the Win flow's demographics step). Null
  drops the number from the copy.
- **Place** is the picked office's `city`, else the city in the EO org's
  district name (`servePlaceOf`: contracts' `cityFromDistrictName` and
  `cityNameCase`, the path the Serve home's `useServePlace` takes; the name
  is read on load and from each office PATCH), else "your district". A
  BallotReady office often has no city (Asheville City Council).
  The first step reads "You were elected to represent the {people} people
  living in {place}" (the number is the accent), or "You were elected to
  represent the people living in {place}" without a population. The count-up starts at 0, so the number
  holds a placeholder until it moves and never reads "0 people".
- **Dots** come from `POST /v1/contacts/points` with no filters (the contacts
  wizard's endpoint: bare coordinates for the district, capped). The ids are
  dropped in the query function. A seeded random pick of ~640 keeps the
  density, so each dot is about population / dots residents. Dots are
  placed in Web Mercator and fitted to the view, and the camera that fit
  implies (`basemapZoom`) frames the basemap, so each dot sits on its street.
  The frame is square from `md` up and 16:10 below it. Both fits are built
  once when the data lands, and the step shows the one for the current
  width; the frame takes its shape from the model, so they never disagree.
- **Basemap** (`DistrictBasemap`): maplibre with Geoapify's full-color `osm-bright`
  style and the `NEXT_PUBLIC_GEOAPIFY_TILES_KEY` the contacts and
  door-knocking maps use, with the same compact attribution. maplibre opens
  a compact attribution expanded and collapses it only on the first drag, so
  every one of these maps collapses it on `load` to its "i" button; the
  attribution itself stays (OSM ODbL and the Geoapify plan require it). One map instance
  for all four steps; `interactive: false`, so it is a picture with no
  drag, zoom or scroll capture. maplibre is imported inside the effect, the
  dots never wait for it, and no key, no WebGL or a refused tile leaves the
  muted frame. Dots carry a white edge (`stroke-card`) so they stand out on the
  colors. There is no district boundary geometry, so no outline.
  maplibre's stylesheet sets `position: relative` on its map element and,
  unlayered, beats Tailwind's `absolute`, so a wrapper is positioned and the
  map element only fills it (`h-full w-full`). Positioning the map element
  itself gives it zero height: no tiles, no attribution.
- **Fallback**: no EO, no position, a 4xx/5xx, under 100 points, or no data
  within 8 seconds draws a stand-in district (its own outline and a City Hall
  marker, no tiles). The
  map never swaps once drawn, and the step never errors. Because a
  district-wide points read can outlast that wait, the flow prefetches the
  points and stats (`districtPointsQueryOptions`, keyed by office and
  position) as soon as an office is on the org at load, as it is for a
  winner or a prefill; an office picked this session is read when the story
  mounts.
- **The picks are illustrative**: the loud cluster is the 12 dots nearest the
  middle; the sample is a few dots (`SAMPLE_PER_CELL`, 4) picked at random in
  each part of a 4 by 4 grid over the district, so it spreads across the map;
  half of it fills in on the grow step. No count is shown, on the map or in
  the copy: the sample step's headline is "Hear from every part of your
  community", its line is "We reach people in every neighborhood, age group,
  race and gender, so you hear what everyone thinks." (never "at random":
  the panel's draw is steered to balance the district), and its
  info box says the aim ("We aim to hear from every age group, neighborhood,
  race and gender in your district.").
- **Motion** (`DISTRICT_MOTION`): intro sweeps in by neighborhood over ~1.2s
  with a 1s count-up, once a session; dim 400ms with a one-time pop on the
  loud cluster (`animate-pop-in`); sample 600ms with a 5ms stagger; grow turns
  the sample to rings, then fills half of it at a 40ms stagger. Back runs 300ms with
  no stagger. Reduced motion shows each end state. The four steps render one
  `DistrictStoryStep`, so the map stays mounted and only its mode changes.
  No Lottie: the map is per-district data.
