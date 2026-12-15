---
name: design-lifecycle
description: Define the user journey and lifecycle for a feature before anyone designs a screen. Starts from the experience in a few plain sentences and the one behavior it builds, then finds the cadence the lifecycle orients around, the beats from day 0 to the point the journey sticks, what brings the user back, and how other products move people through the same shape of journey, with screenshots. Ends in one page a designer can start from. Use whenever someone talks about a user journey, a lifecycle or a user cadence, and assume they want it mapped this way, even if they don't ask for a page. Also for "what happens after onboarding", an activation or retention path, how often users come back, or context to hand a designer before gp-design. Not for screens, mockups or UX options; that is gp-design.
---

# Design lifecycle

A lifecycle page answers one question for a feature: **where is the user, and
what's next?** It lays the user's journey on a real calendar, says what brings
them back at each step, and shows how other products solve the same shape of
journey. It is context for a designer, not a design. Paradigms and screens come
later, from `gp-design`.

The reader is a product designer or PM picking up the feature. They should
finish knowing the rhythm the feature lives on, the moments that matter, what
is decided and what is still open.

## Before you start

Read these, every time:

- `docs/product-design.md`: intro and "Before you design: a feature reaches the
  whole product".
- `docs/design-memory/fixtures.md`: pick the fixture person and place for the
  story. Read only the sections for the product in play.
- `docs/product-copy.md` and, for Serve, `docs/product-vocabulary.md`. Write
  every line in the user's words.
- The feature's ClickUp card, if there is one (one-pager, brief, agent notes).
- The code the journey touches, enough to mark what exists today. Use an
  `Explore` agent for the sweep.

Customer evidence (quotes, names, transcripts) stays in `product-os`. Never put
it in this repo, the page's source files here, a commit or a PR. The published
page may summarize what customers said; it never names them.

## Principles

These came from corrections. Each one changed a page.

- **Experience first.** Before any analysis, the journey fits in three to five
  plain sentences in the user's words (here: I show up having heard from my
  constituents, vote with that, and tell them after). Everything on the page
  serves that paragraph.
- **One behavior, everything else fenced out.** Name the single habit or
  outcome the journey builds and list what is out of scope. Features on the
  card that don't serve it go on a "later" line, not the page.

- **Cadence, not clock.** The lifecycle orients around one assumed cadence.
  If the interval varies by user, assume one and say so (a council that meets
  every two weeks). Stages, calendar and roadmap run one beat of it at a time.
- **Cadences come in two kinds.** Calendar cadences repeat on dates (a
  meeting, a billing cycle). Event cadences are ordered steps where the next
  starts when the last one lands (results in, then options, then a decision).
  Same method for both.
- **Cadences are independent and meet.** The user often knows something
  before the system does (an item coming weeks before the agenda posts). Don't
  couple one cadence to another's dates; mark where they meet.
- **Give realistic durations.** Users don't know what is possible or how long
  it takes. Name the steps and how long each usually takes, so a slow step
  doesn't read as failure. Without this they assume everything fits in two
  weeks.
- **Never a state matrix.** Write the moments in the user's terms. If the page
  starts to look like project software (statuses, queues, boards, overdue
  flags), rewrite it. The product is a helper that did the work, not a tracker.
- **Merge before you add.** A new return trigger should first try to change an
  existing one (lead the existing email with the user's goal) before becoming
  a new send. Drop triggers a human team already owns. Before marking any
  trigger new, search the Segment events in gp-api (`EVENTS` in
  `src/vendors/segment/segment.types.ts`) for one that already fires at that
  moment; HubSpot sends usually hang off those.
- **Close each cycle with a reason to grow.** The end of a cycle (an outcome,
  a recap) is the best moment to reach new people. Say how it grows the
  audience.
- **Say what data you assume.** If a stage depends on data we may not have
  (an early signal, an outcome), say where it would come from, how reliable it
  is, and what the design should assume. Label anything uncertain "expected",
  not "scheduled".
- **The long-running goal can be a habit.** It isn't always a feature object
  like a project. Sometimes it is a behavior to build (asking constituents
  before every meeting), and the beats show it taking hold.
- **Reach the user more than they visit.** Most users won't open the app on a
  quiet day. Say which moments go to them and which wait for a visit. Don't
  pick channels: messages go by email, text or both per the user's
  notification preferences, unless the person says otherwise.

## Where to stop and ask

Stop at four points to check with the person, because these are where a
wrong guess bends everything after it. Never ask what the card, the code or
the fixtures already answer.

- **Stop 0, before step 1 (the experience).** Draft it yourself from the
  card, the brief or the person's ask: the experience in three to five
  sentences, the one behavior it builds, and what is out of scope. Ask "Is
  this the journey?" The person corrects a draft; they never write it from
  scratch.
- **Stop 1, after step 2 (cadences).** Which cadence the lifecycle orients
  around, its assumed interval, and whether the user can know things before
  the system does.
- **Stop 2, after step 5 (first lifecycle draft), before research.** Show the
  stages with their durations. Ask which steps can be combined or run in
  parallel, and whether any duration looks wrong.
- **Stop 3, before step 7 (triggers).** Check what already exists first, then
  ask only what the code can't answer: which triggers a human team owns, and
  what to assume we can build (an outcome captured for the user, an early
  signal).

Rules for every stop:

- At most four questions, asked together with `AskUserQuestion`.
- Each question offers the recommended answer first, so a quick yes keeps it
  moving.
- If the person says "just run it," skip the stops. Put your draft experience
  and scope at the top of the page and your assumptions in the designer
  section, for them to correct in comments.

## The method

Run the steps in order. Each step's instance details go in a "(here, ...)"
aside, so the page reads for the feature and the method stays general.

1. **Start where the user lands.** Read the last screen of the flow before
   (here, the onboarding recap) and write what they were promised.
2. **Find the cadences.** List every rhythm that gives the user a reason to
   come back, calendar or event. Pick the one the lifecycle orients around and
   assume its interval. Say what is known when and what sets each one off.
   Then stop and ask (stop 1).
3. **Do the time math.** What share of days does each cadence have something
   to say? For an event cadence, use how long each step usually takes. The
   cadence with something to say on most days leads by default. Finish with
   one insight that shapes the journey (here, the agenda window is shorter
   than a round of answers takes). If there isn't one, the analysis isn't
   done.
4. **Lay one fixture story on a real calendar** at the assumed cadence,
   starting today. Include the dead zones (holidays, a term start, a season
   off).
5. **Write the lifecycle one beat at a time,** from day 0 to the first win and
   back to the start. Each stage gets dates, what the user does, what the
   product did for them, and how long it usually takes. Then stop and ask
   (stop 2).
6. **List the moments where cadences meet or hand off,** and what the user
   needs from the product at each. User's terms only.
7. **List return triggers.** Stop and ask first (stop 3). Mark each as
   exists today or new, with when it fires and what it leads with. Merge
   before you add.
8. **Turn the lifecycle into a roadmap:** each long-running goal (here, a
   priority) across the coming beats of the cadence, with where each date came
   from and a nudge at each milestone.
9. **Run the greenfield lens.** Ask how the page would change if nothing
   existed today. Separate what comes from the user's world from what comes
   from our code. Code decides cost and order, not the journey. Mark which
   greenfield ideas the current plan already moves toward.
10. **Research how other products move people through the same shape,** in
    any vertical. See "Research" below.
11. **Only then, sketch two or three ways the feature's main surface could
    carry the journey** (here, Home), each on a quiet day and a day the
    cadences meet. Keep them rough: directions, not designs.
12. **End with at most five decisions,** each with a recommendation. When the
    person answers, record them on the card, and on the page only if it has a
    decisions section.

## Research

Match on the shape of the journey, not the industry: a funnel, a timeline, a
recurring cycle or an ordered sequence of events. Leave out calendar and
scheduling apps; they show dates, not journeys. Aim for 8 to 15 products.

For each product, note:

- what pulls people back at each stage
- what they see before, during and after the key moment
- how gaps, breaks and drop-off are handled
- how a long arc sits over short cycles
- what to avoid

Then pull the patterns across products (5 to 8) and an avoid list. Run the web
research in a background agent with these questions, and have it open every
source it cites. Research from an earlier run can be reused when the journey
shape matches. On the page, keep 4 to 6 examples, each placed next to the
moment it informs; no separate gallery.

**Screenshots.** Capture each product's key screen for the designer with
Playwright (`require('playwright')`, `deviceScaleFactor: 2`). Prefer the
product's own help or marketing pages, which show the real UI without a
sign-in. Save images to the work folder, never the repo. When a page blocks
automation or needs a login, link it and say so; never fake a screenshot.

## The page

One page, published with the `artifacts` skill (a Claude artifact only when
the person asks for one). Run every step of the method, but most of what it
produces is working notes. The page carries only what the reader needs to
picture the journey, and should read in five minutes.

Always include:

1. One line on the journey and the cadence it orients around.
2. A timeline drawing of the fixture story: the cadence on top, the
   long-running goal below, the points where they meet marked.
3. The loop: what happens before, at and after the cadence's key moment.
4. The one insight from the time math, in two or three sentences (here, the
   agenda window is too short for a good round of answers, so the habit has to
   move into the quiet weeks).
5. The beats, from day 0 to the point the journey sticks.
6. What pulls the user back: one table of triggers, each with when it fires,
   what it leads with and whether it exists today.
7. How other products do it: 4 to 6 examples with screenshots, each tied to a
   moment in the loop, and a one-line avoid list.
8. For the designer: assumptions (data included) and what is open.

Add only when the journey needs it or the person asks: a roadmap, durations
for an event cadence, the greenfield lens, directions for the main surface,
decisions. If a section doesn't change what the designer would draw, leave it
in the notes.

The first draft carries only the sections above. Add the optional ones when
the person asks, not in advance.

Write for a phone-first user. No state tables. Before you share it, read the
page as the reader would: every table and list in the right order, steps in
sequence, nothing said twice. Check it with Playwright on desktop and phone
width, with no console errors.

## Review loop

Reviewers comment on the page. Answer each comment in its thread, change the
page, and keep a running notes file in the work folder (never the repo) with
each correction. When a correction is a rule for every lifecycle, not just
this one, propose adding it to "Principles" above in a PR.

## Handing off

When the person signs off, update the feature's ClickUp card with the settled
answers (never change its status), and offer to start `gp-design` with the
page as its input.
