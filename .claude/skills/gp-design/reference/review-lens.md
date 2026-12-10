# Review lens: the questions the page has to answer

These are the questions our head of product asks in every design review. The page
answers them before anyone has to ask. The builder uses them three times: to
write How we read the task at the top of the page (step 4), as the bar every
option is drawn to (steps 5 and 6), and as a self-check before showing anything
(step 7). The senior design review (step 8, on request) asks the same
questions with fresh eyes.

When the ticket, the code or the data can't answer a question, write "Unknown" on
the page and put the question in the comment you post back. Never invent a number.

## 1. Who are we designing for?

- What specific user problem does this solve? Answer this before looking at any
  solution. If you can't, the page isn't ready.
- Where do users come from when they reach this, and what do they expect when they
  arrive? This is the entry point every option starts on.
- What device? What is the phone and desktop split? (Amplitude, if you have it.)
- Is this a design problem at all, or a product or marketing problem? They have
  different fixes. If it isn't a design problem, say so in the post-back.

## 2. What are we proposing?

- Are the three options meaningfully different in how they answer the question?
  Two options that differ only in their container (a side sheet and a full page, a
  modal and a new route) are one option. Replace one of them.
- What happens before and after these screens? Which emails, texts or
  notifications does each option trigger? A screen is almost never the end of the
  journey.
- What does the user see when it goes wrong, while it's working, and when they
  come back later to work that finished without them? How do they fix or undo
  it? These go in the Other states appendix, not the main frame.
- Is everything on the page something the task asks for? A section, step or
  screen beyond the ask is a line under "Not drawn" in `#brief-not-solved`,
  not part of the design and not a question.
- Does it change a component other screens use? Which screens, and is that
  asked under "Decisions needed"?
- Does it work for every product the ticket names? Win and Serve share one frame
  with a switch; only screens that really differ are drawn twice.
- What cheap variants are worth testing later (copy length, color, photo or
  illustration)? List them in the post-back, not on the page.

## 3. How will we measure success?

- What metric are we trying to move?
- What is the primary call to action, and which secondary actions also count as
  success?
- Is there a current version, and what are its baseline numbers (bounce, scroll
  depth, completion)? If scroll depth is low, content far down the page barely counts.

## 4. When will we know?

- How long until we know which option worked? Could we know faster with a shorter
  test window?

## Presentation

- Phone first.
- Show today's screen before the change when the design changes an existing
  screen and the before is needed to judge it: a state labeled "Today:
  <screen>" ("Other states appendix" in `wireframe-build.md`).
- Copy the page around the feature from source, so the change sits in its real
  context.
- Say what feedback we want today, and the context someone needs to give it.
- The design opens the page. The elevator summary follows it, under How we
  read the task: user, problem, solution, data and measurement, one sentence
  each ("Page rules" in `wireframe-build.md`).

## The design itself

Check every option against `docs/product-design.md` and
`docs/design-memory/learned.md`, especially:

- Can every heading and step indicator be read in a second? (`learned.md` rule 33)
- Are lists of six or more grouped and named? (`learned.md` rule 34)
- Does it show the top one to three things and let people go deeper? (`learned.md` rule 35)
- Is the value said in dollars or outcomes where the user decides to pay or
  commit? (`learned.md` rule 32)
- Are buttons on the right, and does the stepper fit the flow? (`learned.md` rules 37 and 38)
- A control that sets an input (tone, goal, audience) stays before what it
  produces; never move it below its output.
- When steps are reordered or added, does every screen show only data the user
  or the system has produced by then (AI drafts, uploads, counts)? Draw the
  empty version where it doesn't exist yet. And when a step opens prefilled
  (AI draft, saved draft, known data), draw every field the system fills; an
  empty field the system always fills is an impossible state. Its real empty
  state is the wait (`docs/product-design.md` §11).
- Does every step in Desktop preview carry the same fields, controls and
  actions as on the phone (`docs/product-design.md` §10)?
- Does every Other states screen follow `docs/product-design.md` §6 and §11
  (no bare "...ing..." loading line; AI waits per §11)?
- Does one fixture case (one issue, survey or message) run through every
  screen, result, text, email and record, and do dates and states agree
  across screens ("People and data" in `options-workflow.md`)?
- Can every screen in Other states really happen for the fixture person,
  with the dates and values the page shows? A failure or loading state needs
  a request the step really makes for this person: read the handler first (a
  save that runs only `if (campaign)` never fails for someone who has no
  campaign yet). Any other state needs its condition in code to hold for
  that data on the page's one "today" ("People and data" in
  `options-workflow.md`): a task can't be overdue and due next week on two
  screens.
- Is every rulebook-vs-code conflict, dropped behavior and ADR reversal on the
  page, and does each reversal of a record a person decided quote the task
  clause that asks for it?
- Small type, low contrast, or a flow only a technical user would get through are
  accessibility problems. Fix them.

## The senior designer's questions

The questions the senior design review asks (`senior-review.md`). The builder
answers them first, while drawing and again in step 7, so the first draft
already holds up to them. A "Do" is a must-fix.

### Task reviewer

Does it solve the task and follow every clause of the
designer's direction? Is every other question in this file answered on the
page? On an options page, are the three options really
different approaches, not one design three ways? Does any option change an
existing system (lists, filters, outreach) the ticket doesn't ask to
change? Read `<work>/notes/coverage.md`: is every clause of the ticket and
the direction on it, and is each one really drawn on the screen it names
or asked in #questions? Does any option reverse or drop an active ADR a
person decided without a quoted task clause asking for it? That is a Do.
Does it hold up on a phone and on desktop? Are the hierarchy, copy and
every state (empty, loading, AI working, error, filled) right? Does every
loading or AI working state take the same space as the content that
replaces it, so nothing jumps when it arrives? Is nothing invented, and is
nothing drawn that the task didn't ask for? Are the open questions and the
list of what changes honest, complete and ranked?

### Rules reviewer

Does it follow the rulebook and the design system,
built only from existing components through their documented props, with
no undeclared restyles and no hardcoded colors, sizes or spacing? Check
every declared mutation (the Mutations list): is there an existing product
solution it duplicates, and is there really no component? Any undeclared
visual override or hardcoded value is a Do. Does any "Not drawn" row
cover page chrome (the sidebar, the title bar, the chat dock) rather than a
closed dialog, a flag branch or a staff-only part? That is a Do. Is every copied screen
faithful to today's product? Does every rule in `learned.md` hold, and
does the copy pass the copy docs? Read the accessibility lines from
`scripts/flow/shoot.mjs`: one on markup the design adds is a Do; one on a
screen copied as shipped goes under "Rulebook vs code". Check the hover
and focus crops in `controls/`; disable each control that can be disabled
and screenshot it, which no crop shows. Does it change a component other
screens use without asking under Decisions needed?
