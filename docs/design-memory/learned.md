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
Rules 53 to 57 came from the Know Your Opponent free preview design on
2026-12-01, where a full-page pitch was replaced by a locked preview and gate.
Rule 46 was widened on 2026-11-06 from the civic panel heads-up post review, which
found 4 invented elements (a made-up flow label, a one-step editor in place of the
social flow, a chat card showing the whole post, a hidden turn drawn as a message).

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
54. One gate, one title per way in: the title repeats the words of the button
    that opened it ("Join Pro to read" opens "Join Pro to read their brief").
    The pitch card under it stays the same. The outreach gates' titles in
    `gateCopy.ts` are the reference. (earned)

## Content

7. Use the fixtures in `fixtures.md`. Do not invent a new city, persona, or data
   set for each design. Recurring characters make review faster. (seeded)
8. Hardcode at least one example end to end. A design where every card says
   "Lorem ipsum" cannot be reviewed for whether the concept works. (seeded)
9. Anchor comparisons to similar-size local jurisdictions, never national averages.
   A town of 32,000 does not care what the national median is. (seeded)
10. Every factual claim carries a visible inline citation. Sources are shown, not
    hidden behind a click. (seeded)

## Hierarchy

11. The user already knows their priorities. The agent does research and
    translation, it does not generate opinions or tell them what to care about. (seeded)
12. Show a working set: cap the list and collapse the rest. See `product-design.md` §8. (seeded)
13. Anything generated gets a correction affordance: thumbs up and down plus an
    open text field. (seeded)
14. Output that someone would take into a meeting must be printable. (seeded)
19. No overlines. See `product-design.md` §8. (earned)
20. Card and section titles are never larger than the page title. Place, not
    size, sets the section apart: the page title is in the title bar, the
    section in the content. A question on a form page is a label, not a
    second page title. See `product-design.md` §8. (earned)
33. If a heading or step indicator takes more than a second to read, simplify it.
    One line, dark text, large: "Tells me what step I'm on." Three lines of gray
    text is the failure case. (earned)
34. Six or more items get grouped under named sections. See `product-design.md` §8. (earned)
35. Show the top one to three things, then "See more". See `product-design.md` §8. (earned)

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
25. An "add another" control under a list is a `Button variant="outline"` with
    a plus icon, never a gray dashed box that reads as an empty slot. (earned)
26. End every page with 128px of space. See `product-design.md` §8. (earned)
27. A page you step into and back out of drops the sidebar and opens on a back arrow. See `product-design.md` §8. (earned)
36. Mobile first, fold first. See `product-design.md` §10. (earned)
37. Buttons go on the right of their row. See `product-design.md` §8. (earned)
38. Short, consistent flows use a horizontal stepper. Flows where steps need
    explaining use a vertical stepper, so the user always knows where they are.
    (earned)
39. A long or demanding flow opens with a prep screen that says what the user
    needs before they begin. Never hide instructions as small gray text inside
    accordion items. (earned)
55. A locked feature shows what it does, not an ad for it. Show one fully
    written sample, tagged "Example", drawn exactly as the Pro screen ships,
    then an inline locked card: the Recommended voter lists card on Voter Data
    (dashed border, Pro badge with lock, one line, one button). Never fill a
    locked area with `Skeleton` bars or gray placeholder lines, because
    `Skeleton` means loading and the user waits for content that never
    comes. (earned)
56. The Pro badge with lock sits on locked cards only, once per locked
    section. Not above a page heading, and not on every row. A row the user
    can unlock gets a "Join Pro to …" outline button instead. (earned)
57. A free preview of a Pro screen matches the Pro screen: the same card,
    headings, sources and links, so upgrading changes what is on the page,
    not how it looks. A fix to one is made to both. (earned)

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
45. Once a direction is picked, drop the other options. Reply to and resolve every
    open thread, say what is today's and what is new, and ping Slack. (earned)
46. Nothing on a screen is invented: `product-design.md` §7. (earned)
49. Draw an existing page whole, as it ships, around the change: read the page's
    composition in code (which components it mounts, in what order) before drawing
    any part of it. Leaving out a shipped element, or adding one the page doesn't
    mount, redesigns it. (earned)
50. Click the change's whole path in the built page before handing it back: every
    step works, and every menu, drawer and dialog stays inside the frame. A menu
    the frame cuts off is a bug, not a rendering quirk. (earned)
51. To change a value the screen already shows, like a task's date, make that value
    the control and make it look editable. Don't add a menu item that does the
    same thing. (earned)
52. Shipped menus and their wording stay as they are unless the task names them.
    A new action does not take the place of a shipped one by default. (earned)

---

## Retired

Rules that were tried and did not hold up. Kept briefly so they are not
re-proposed, then deleted.

*(none yet)*
