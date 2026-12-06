# Evals

A fixed task to rerun after any change to this skill, so a change shows up as a
difference between two runs, not as a new task's quirks. Run it in its own folder,
`~/Documents/gp-design-2/eval-email-<date>/`, and keep every run's folder.

## The task

**Email editor.** ClickUp `17tnw2bgd47` (Email outreach - Candidates need one
flexible email template), Win only, the candidate starts on the Outreach page and
picks Email. Read the ticket in ClickUp; without ClickUp access, the direction below
is the task. The designer's direction, binding:

- Rework the existing templates into one template. Inside it: a color choice
  (about three) and a built-in photo.
- The editor feels like a very simple classic email newsletter builder: the email
  itself is the canvas, with placeholder blocks filled in place (photo, headline,
  message, a button with text and link or removed, an optional profile link). No
  on/off switches for blocks.
- Tone of voice comes first in the editor, before the text: it is the input the AI
  draft is written from.
- An Editor / Preview switch; Preview has phone and desktop.
- "Send a test to myself" is on the editor screen and on the ready-to-send
  (review) step.
- Text inside the email is left-aligned by default.

## Pass

- `build.mjs`, `lint.mjs` and `shoot.mjs` all pass.
- Every clause of the direction is drawn on a named screen or asked under Questions.
- Both links exist: the prototype opens on the phone frame with Desktop preview,
  Canvas and Show how it's built; the canvas has the desktop row, the phone row
  and the states.

## Compare with the last run

For the new run next to the previous one (the first baseline is the old
`gp-design` run `eval-1-v3-2026-11-19`, 36 minutes from setup to done), write:

- Minutes from taking the task to both links.
- Pass or fail on each line above, then and now.
- Direction clauses drawn, asked, or missed.
- States drawn, and gaps listed.
- The same screens side by side at 1280 and 375.

A change lands only when nothing goes from pass to fail and the time doesn't
grow. Put the comparison in the PR body.
