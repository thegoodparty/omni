# Learned rules

Every rule here exists because someone had to give the correction at least once.
Apply all of them on the first pass.

Foundational rules live in `docs/product-design.md`. When a rule here becomes
one, it moves there and its entry here only points to it, so the two never
disagree.

**Session log:** seeded 2026-09-08 from existing GoodParty briefs and process docs.
Entries marked `(seeded)` were inferred from written conventions rather than earned
from a real correction. Delete any that turn out to be wrong. That is expected.
Entries marked `(earned)` came from corrections in product design sessions, first
captured 2026-10-07 from the candidate Home and Game Plan work. Rules 31 to 41 were
added 2026-10-28 from the head of product's distilled design review notes.
Rules 42 to 46 came from the same day's review of the import contacts prototype.
Rule 47 came from the outreach channel tile labels review on 2026-10-30.
Rule 48 came from the Nov 23 plan page boards (design-system break #2).
Rules 49 to 52 came from the head of product's review of the plan task reschedule
prototype on 2026-12-01, which put a new item in a shipped menu and drew a menu
the phone frame cut off, so the flow could not be clicked through. The same
review added the tappable-date exception to rule 30.
Rule 53 came from the Know Your Opponent free preview design on 2026-12-01,
whose old pitch promised sections the report no longer showed.
Rule 46 was widened on 2026-11-06 from the civic panel heads-up post review, which
found 4 invented elements (a made-up flow label, a one-step editor in place of the
social flow, a chat card showing the whole post, a hidden turn drawn as a message).
Rules 54 to 66 came from the head of product's Civic Panel sign-up and surveys
reviews on 2026-12-08 and 2026-12-09 (about 40 corrections across both designs);
the same reviews rewrote rule 45, widened rule 49 and added rule 38's exception.
Rules 67 to 73 came from the texting opt-out list design on 2026-12-10
(16 corrections, 7 kept); the same review widened rule 64.
Rule 78 came from the priority results "Who answered" redesign on
2026-12-16 (8 corrections, 7 kept); the same review widened rule 63.
Rule 91 came from the hydrate-to-load-details naming review on 2026-12-14.

---

## Copy

1. Plain US English. Short sentences. If a candidate or a part-time council member
   would not say it out loud, rewrite it. (seeded)
2. No em dashes. Ever. One exception: an empty value in a table cell is an em dash
   ("—"), never "n/a". (seeded)
3. No emoji. (seeded)
4. Sentence case for every heading, label, button, and nav item. Not title case. (seeded)
5. Call them agents, never chatbots. (seeded)
6. Write in the user's voice, not the product's. A generated summary should read
   like the official wrote it, not like software describing itself. (seeded)
17. Do not repeat the same helper line under every field or question. If each one
    carries the same sentence, it says nothing; cut it and let the question and
    its example do the work. (earned)
18. A tag or label earns its place by saying something true and specific to this
    item, like a real deadline. Labels that would show on every visit ("Start
    here", "High priority") are noise. (earned)
28. One line of text above a primary card, not two, and it speaks to that
    card: a door-knocking task gets "One door at a time", the story task gets
    "Tell it your way". The line stays while its card is in front and changes
    when the card does. It can cheer or instruct. A second line that only
    points at the card ("Here's what to do next") is redundant, since the card
    is what's next. (earned)
29. Never tell users something we cannot know is true. Encouragement about
    their own effort is fine; claims about their race ("Your neighbors are with
    you", "Momentum is building") are not, unless the data says so. (earned)
30. A date on a card is plain, muted text with a calendar icon, after the
    description, not a badge. It turns warning (never red, which means an
    error) and says so in words only when it is close or past: "Due today",
    "3 days overdue". At most one badge per card. A date the user can tap to
    change is a link and stays link blue at every urgency; the words carry how
    close or late it is. (earned)
47. A channel tile (`ChannelCard`) carries at most one tag, in its top-left
    corner: an icon and a few words. Muted for a condition or a deadline (Pro,
    or "Verify by Nov. 14" with rule 30's calendar icon), info blue for an
    offer ("Free offer"). Never orange or red: a deadline is a reminder, not
    an alarm. The tag replaces dimming the tile, and every tile keeps the
    tag's room so a tag never moves the icon. This is the one place a date
    sits in a label rather than as rule 30's muted line, because a tile has no
    description line to carry it. (earned)
31. A call to action names the specific thing the user gets: "5,000 free texts"
    beats "Free bonus offer". Flat, vague or template-sounding copy gets
    rewritten. (earned)
32. Show the value inside the flow, not only in a feature table. Upgrade and
    paywall screens say what the user gets in dollars or outcomes ("Here's what
    you get for $10 a month"). Any outcome claim follows rules 10 and 29: true,
    and cited. (earned)
48. "Campaign Manager" is the product name for the Win AI assistant, so the Win
    plan page keeps it ("Campaign plan and manager", "Add a campaign manager
    and volunteers"). It is an exception to rule 5 and to the Serve ban on
    "Campaign Manager" as a role label: the plan page is Win-only.
    See `docs/product-vocabulary.md`. (earned)
53. An upsell claims only what the product ships today. Read the screen it sells
    before writing the pitch, and when that screen drops a section, the pitch
    drops it in the same change. A pitch that promised voting records and
    finance the report never showed is how this rule was earned. (earned)
54. Say who is speaking. A notice that something finished (a survey closed)
    reads as a system notice: the product's voice, no signature. A message
    from the official is all about what they did and what comes next, and
    never restates results the reader already has. (earned)
55. A later step echoes what the user chose earlier ("You picked speeding and
    the crossing guard") in place of a line that fits any answer. (earned)
56. A button label is a verb and its object. A label that grows to explain
    itself goes back to the short one; the screen carries the rest. (earned)
70. One feature, one name. The entry link, the page title and the settings
    card use the same words, and those words match how sibling features are
    named ("Texting opt-out list" beside "Texting Compliance"). (earned)

## Content

7. Use the fixtures in `fixtures.md`. Do not invent a new city, persona, or data
   set for each design. Recurring characters make review faster. (seeded)
8. Hardcode at least one example end to end. A design where every card says
   "Lorem ipsum" cannot be reviewed for whether the concept works. (seeded)
9. Anchor comparisons to similar-size local jurisdictions, never national averages.
   A town of 32,000 does not care what the national median is. (seeded)
10. Every factual claim carries a visible inline citation. Sources are shown, not
    hidden behind a click. (seeded)
67. A count the user sees before paying is the number they pay for. Show it
    after duplicates and exclusions are removed, and show that same number on
    every later step, review included. A bigger number up front that shrinks
    at checkout reads as a bait and switch. (earned)

## Hierarchy

11. The user already knows their priorities. The agent does research and
    translation, it does not generate opinions or tell them what to care about. (seeded)
12. Show a working set: cap the list and collapse the rest. See `product-design.md` §8. (seeded)
13. Anything generated gets a correction affordance: thumbs up and down plus an
    open text field. (seeded)
14. Output that someone would take into a meeting must be printable. (seeded)
19. No overlines. See `product-design.md` §8. The small label over a card
    title (Free offer, Recommended) stays as it is for now. Decided by Eugene
    2026-12-22. (earned)
20. Card and section titles are never larger than the page title. Place, not
    size, sets the section apart: the page title is in the title bar, the
    section in the content. A question on a form page is a label, not a
    second page title. See `product-design.md` §8. (earned)
33. If a heading or step indicator takes more than a second to read, simplify it.
    One line, dark text, large: "Tells me what step I'm on." Three lines of gray
    text is the failure case. (earned)
34. Six or more items get grouped under named sections. See `product-design.md` §8. (earned)
35. Show the top one to three things, then "See more". See `product-design.md` §8. (earned)
57. The agent drafts, the official approves. Questions, answers and messages
    come written; the official changes them by talking to the agent, not by
    filling in an editor. (earned)
58. A feature lives where the work happens: on the thing it serves (a
    priority's survey in that priority's rail), not on a page about the
    audience. An event about a person goes in their record's activity feed
    and links back to the thing. (earned)
59. A section with nothing in it yet stays hidden. Only the page's main list
    gets an empty state. (earned)
60. Advice we give users is not a product rule. Don't enforce a loose
    guideline (wait 30 days between updates) in the UI; let them act. (earned)
68. When a page has more than one part (a search to add people and the
    list they join), each part gets a short label that says what it holds:
    "Add someone to your list", "On your opt-out list". Rows with no label
    under a search read as search results. (earned)
71. Each number appears once on a screen. Before adding a count or price,
    search the screen for it, button labels included; when a caption
    already shows it, the button drops it ("Continue", not "Continue
    (4,812)"). Reuse the shipped line that pairs count and cost ("Message
    4,812 voters for $168.42") rather than adding a new one. Read top to
    bottom: what was picked, how many, what it costs, then any secondary
    action on its own row. A secondary action never shares a row with a
    number it doesn't change. (earned)

## Naming

91. An internal step that reads a record's full details is "loading details":
    `loadDetails`/`fetchDetails` in code, "load details" in prose. Never
    "hydrate", which in a React app already means the browser taking over the
    server-rendered markup. (earned)

## Form

15. Reuse the existing product family shell. Header, nav, card styling, typography,
    and the right-side source drawer should be identical across features so it
    reads as one product. (seeded)
16. Light theme, generous whitespace, clean and trustworthy over clever. (seeded)
21. Borders, not shadows, on cards. See `product-design.md` §8. (earned)
22. Body text is 14px; inputs keep the styleguide's size (16px on a phone, 14px from 768px). See `product-design.md` §8. (earned)
23. Text areas look the same everywhere. The outreach compose card is the
    reference: the field sits seamless inside the card, with a full-width footer
    under a rule holding quiet ghost actions (Improve with AI, the mic). (earned)
24. Every icon-only button gets a tooltip that says what it does, except a
    close ×, which everyone already reads. (earned)
25. An "add another" control under a list of cards in a form is a
    `Button variant="ghostPrimary"` with a plus icon, centered on desktop and
    full width on a phone (Your Story, community issues, the candidate
    profile's policy priorities, website issues, public profile experience and
    accomplishments). Opponents keeps it centered at its own width. Under a
    grid of cards (website issues) it sits at the left edge on desktop, since
    a half-filled last row makes a centered button look off. In a toolbar,
    a map panel, a filter row or a dialog it is a `Button variant="outline"`
    with a plus icon. Never a gray dashed box that reads as an empty slot.
    Decided by Eugene 2026-12-14. (earned)
26. End every page with 128px of space. See `product-design.md` §8. (earned)
27. A page you step into and back out of drops the sidebar and opens on a back arrow. See `product-design.md` §8. (earned)
36. Mobile first, fold first. See `product-design.md` §10. (earned)
37. Buttons go on the right of their row. See `product-design.md` §8. (earned)
38. Short, consistent flows use a horizontal stepper. Flows where steps need
    explaining use a vertical stepper, so the user always knows where they are.
    A one-step sheet has no stepper. (earned)
39. A long or demanding flow opens with a prep screen that says what the user
    needs before they begin. Never hide instructions as small gray text inside
    accordion items. (earned)
61. Chrome comes from the flow you're in. A badge, stepper or progress bar
    copied from another flow (the SMS flow's badge on a one-step sheet) needs
    a reason here, or it goes. (earned)
62. No tabs or segmented controls to split a short page: people never see
    them. Stack the parts on one scroll. (earned)
63. Breakdowns (shares of answers, counts by group) are charts, not a stack
    of cards. A new item gets a blue dot, centered on its row. Show counts
    ("4 of 48", "No answers") beside any share, never a bare percentage. Who
    was heard from against who lives there is graded on one scale, best to
    worst: about right or more (green), a bit less (yellow), much less (red),
    too few to tell (gray). That scale is the exception to rule 30's "never
    red" (`product-design.md` §9); every row keeps its label, so color is
    never the only signal. Dots are filled. A map and its list stack, map
    full width on top, at every width. (earned)
64. Every screen a user can step into has a visible way back out, previews and
    "try it" modes included. A page opened from the middle of a flow returns
    to that flow step with the user's choices intact, not to the flow's
    start or the dashboard. (earned)
65. Chat inputs are one line with the placeholder "How can I help?", across
    the product. No long prompt and no tall preview box. (earned)
66. Pages an official's constituents see carry the official's identity: name,
    office and avatar in the header, the name linking to their public
    profile. The name is the link; no "profile" link text. (earned)
69. A card title never shares a row with a button that squeezes it on a
    phone. When both won't fit at 375px, the button wraps under the title,
    left-aligned. (earned)
72. The external link icon means the link leaves GoodParty or opens a new
    tab. A button that opens a page inside the product, with Back, carries
    no icon. (earned)
73. A new card on an existing page matches its sibling cards there: the
    same title component, size and weight. If the siblings' titles are
    headings the page sizes itself and they are off the section 8 scale,
    bring them onto it in the same change, so every card sits on the scale
    and none exceeds the page title (rule 20). Never copy an off-scale size.
    A styleguide component's own text size still ships as is (section 8).
    (earned)
74. A confirm that deletes is `AlertDialogAction variant="destructive"`,
    never the default action recolored red through `className`. (earned)
75. A colored tag takes a `Badge` color variant (`lavender`, `blue`,
    `green`…), never a fill painted on through `className`. (earned)
77. Text never sits straight on the page's gray background: it goes in a
    white card (`bg-card`, with its border). A bordered block on a gray page
    is a card, so it is white too. (earned)
78. A chart card's headline names what the data shows, the real gaps
    ("Birch Ln and Orchard Way answered well under their share"), never a
    description of the chart. Caveats about sample size go behind an (i)
    `Tooltip` with `openOnClick`, not inline under the headline. (earned)

## Review

40. Make rules, not one-off calls. When a design makes a choice, write it as "the
    rule is X, unless Y", so the next design makes the same call without a
    review. (earned)
41. When there isn't enough traffic for a test to mean anything, pick the option
    that is simplest to understand, ship it, and learn. (earned)
42. Earn every element: `product-design.md` §7. (earned)
43. Icons come only from the styleguide's lucide set: `product-design.md` §7.
    Check every screen to confirm none renders blank. (earned)
44. When a comment's fix applies to a pattern, apply it everywhere that pattern
    appears and say so, or ask. Never take the narrowest reading. (earned)
45. Once a direction is picked, drop the other options. Reply on every open
    thread and leave resolving to the person who left it. Say what is today's
    and what is new. Post nothing for review unless the person asks; the one
    exception is the styleguide PR for approved new pieces (gp-design §5
    step 2). (earned)
46. Nothing on a screen is invented: `product-design.md` §7. (earned)
49. Draw an existing page whole, as it ships, around the change: read the page's
    composition in code (which components it mounts, in what order) before drawing
    any part of it. Leaving out a shipped element, or adding one the page doesn't
    mount, redesigns it. A page that ships from another repo (the
    goodparty.org/people profile) is rendered from that repo's code with the
    fixture data, never redrawn. (earned)
50. Click the change's whole path in the built page before handing it back: every
    step works, and every menu, drawer and dialog stays inside the frame. A menu
    the frame cuts off is a bug, not a rendering quirk. (earned)
51. To change a value the screen already shows, like a task's date, make that value
    the control and make it look editable. Don't add a menu item that does the
    same thing. (earned)
52. Shipped menus and their wording stay as they are unless the task names them.
    A new action does not take the place of a shipped one by default. (earned)
76. A text link is `Button variant="link" size="inline"` only where it sits in a
    sentence or a line of text ("Need team logins? Upgrade to Team"). A quiet
    action that does something where it stands (Try again, Select all, View
    receipt, Work on this, show more, back) is `Button variant="ghostPrimary"
    size="small"`, never ghost at the inline size, which hugs the text. Keep the
    look it had: an icon only where it had one, medium where it was 16px.
    Decided by Eugene 2026-12-15. (earned)
79. A remove or delete icon in a row or card (a filter condition, a turf, a
    list item) is `IconButton variant="ghost" size="small"` (32px, dark
    icon), never a raw `<button>` or a `Button` shrunk with `size-* p-0`. In
    a card that can also show a `size="small"` menu, both keep the card one
    height. Decided by Eugene 2026-12-16. (earned)
80. A row or card menu is `IconButton variant="ghost"` with the vertical
    three dots (`EllipsisVerticalIcon`, 16px): `size="small"` (32px) on cards
    and rows, `size="xSmall"` (24px) where it sits on a title's line
    (`MoreMenu`), and a header's own button size where it sits among the
    header's other buttons (the outreach drawer, 40px). Never the horizontal dots, never a `Button` shrunk with
    `size-* p-0`. Decided by Eugene 2026-12-16. (earned)
81. A mobile menu's open and close buttons are `IconButton`: `ghost` (40px
    in the dashboard, `size="large"` on the marketing site), never a raw
    `<button>`. A close X that sits on top of another icon takes the
    `neutral` fill so the icon under it does not show through; one on a dark
    surface takes the styleguide's `dark` class to stay light, never a
    `text-white` override. Decided by Eugene 2026-12-16. (earned)
82. A voice input's mic is `IconButton variant="ghost"`; while it records it
    turns `variant="destructive"` (a red circle with a white square), the
    same in every field. Use `DictationMicButton`; a field that must show
    Stop before recording starts keeps its own `IconButton` with the same
    look. Decided by Eugene 2026-12-16. (earned)
83. The remove X on top of a photo or attachment is `IconButton
    variant="neutral" size="small"` (32px, light circle) in the image's
    top right corner, never a hand-built circle in white, red or dark. A
    photo that is not saved yet needs no red to be removed. Decided by Eugene
    2026-12-16. (earned)
84. Never widen a `Button` with extra side padding (`px-8` to `px-16`). A
    button sized to its text keeps the size's own padding; a main action
    that should read wider gets `min-w-60` (240px), `md:min-w-60` when it is
    full width on phone. Decided by Eugene 2026-12-17. (earned)
85. A field's example placeholder ("e.g. …") is upright muted text, as
    Input and Textarea ship it, never italic. A Card keeps its own border,
    corners and shadow (12px, 1px border, no shadow); a hero card may add a
    tint (the win number's blue gradient, the suggested plan's light blue)
    but nothing else. Decided by Eugene 2026-12-17. (earned)
87. A card's action row (a count or label on the left, buttons on the right)
    may wrap: `flex-wrap` on the row and `ml-auto` on the button group, so on
    a narrow phone the buttons move together under the label, side by side
    and inside the card. Buttons keep their size (`small`: 14px text), never
    shrunk to fit. Decided by Eugene 2026-12-17. (earned)
86. In a step where someone writes a message, the tools under the field
    (Improve with AI, the mic, Add first name, Add photo) are
    `ghostMuted`, and Regenerate and Undo are `ghostPrimary size="small"`.
    Add it back, which sits in the line of the error it fixes, is `Button
    variant="link" size="inline"` (underlined, 14px), so it reads apart from
    Undo. A failed AI call, number or check is `Alert
    variant="destructive"` with Try again as `Button variant="alertOutline"
    size="small"` in `AlertAction`; a check's result is an `Alert`
    (destructive or success) with a title, never a Card with a colored
    border. The record bar does not turn red as well. Decided by Eugene
    2026-12-17. (earned)
88. On Home's task cards (Win next task, election result, Serve Chief of
    Staff) the quiet buttons are `size="medium"` (40px), like the primary,
    never shrunk on a phone by className. When a phone can't fit them in
    one row next to each other, they stack full width under the primary,
    8px apart, even if that makes three stacked buttons. Today that is the
    election result card and the Serve task card without Mark done, both at
    320. Where Mark done sits among the quiet buttons (Win and Serve task
    cards), it takes the full width on a phone, so Ask about this and Skip
    share the row under it. The election result card's snooze reads "No
    results" (Bryan, 2026-12-21) so I didn't win and it share one row from
    360. Decided by Eugene 2026-12-18. (earned)
89. Every AI chat input is one look, Storybook's: `ChatPill` with a 2px
    turning ring in the AI token colors (whole pixels only; 1.5px drew 2px on
    two sides and 1px on the others), `IconButton` medium as it ships for
    history, attach and mic, and `AiIcon` in the blue send button, closed or
    open. The open input puts the message on its own line with the icons
    under it, so a phone's width goes to the text. The chat drawer opens to
    92dvh, and the assistant's face is `AiAvatar`. The drawer header keeps a
    16px title and 12px subtitle, and the "can make mistakes" line stays
    11px; both are off the scale on purpose. The open input draws no focus
    ring of its own (no `seamlessFieldHost`): a designer's call, the turning
    ring is the input's look. Decided by Eugene 2026-12-18. (earned)
90. An icon in a `Button` goes in its `icon` prop, with `iconPosition="right"`
    when it follows the label (an external link's arrow), never as a child
    sized and spaced by `className` (`ml-2 size-4`): the button sets its size
    and gap. A quiet action that leaves for another page, like Manage payment
    methods, is `ghostPrimary size="small"` with that icon, not an underlined
    link (rule 76). A `Button asChild` renders only its child, so there the
    icon goes inside the child, still with no size or spacing classes.
    Decided by Eugene 2026-12-21. (earned)
92. In a `Table`, a secondary column (a date, an email, a file, a count) is
    `TableCell tone="muted"` at the table's 14px, and the row's name stays
    plain 400, never `font-medium`. A table of records that wants 44px rows
    and muted headers is `Table density="compact"`, never those classes copied
    onto the table. A long value in a narrow column gets a max width and an
    ellipsis, so the name keeps its width. On a phone, the cards that replace
    a table keep their 12px muted line, as the styleguide's cards do, and the
    name is 400 there too.
    Decided by Eugene 2026-12-22. (earned)

---

## Retired

Rules that were tried and did not hold up. Kept briefly so they are not
re-proposed, then deleted.

*(none yet)*
