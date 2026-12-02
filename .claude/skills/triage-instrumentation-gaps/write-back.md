# Write back: one PR

Once every queue with rows is ruled:

1. **Propose gotchas-book updates for sign-off.** Same shape as Queue B's watchlist
   proposals: you propose, the reviewer picks, you apply. Never edit the book
   unilaterally.

   Run through this session's rulings and collect anything that turned out to be a
   **tooling artifact rather than a product finding** — our counter blind, a window
   straddling a dated change, a provenance column that meant something other than its
   name, a judge that ruled on a premise the data does not support. Also collect any
   **existing row this session contradicted**: a `state · as-of` row whose numbers have
   moved, or one whose fix has since shipped.

   Present them as **"Proposed updates to the gotchas book, from this session"** — one
   block each, ready to paste:

   ```
   ADD     | <symptom, in the words a searcher would type>
   Mitigation: <one line, linking the owning book rather than restating it>
   Status:     invariant | state · as-of YYYY-MM
   Evidence:   <the queue item / event / measurement this came from>

   UPDATE  | <existing row>
   Change:     <what is now wrong, and the re-measured value>
   ```

   Then: list them with a one-line why each, and let the reviewer say yes / no / edit —
   **do not add unilaterally.** Apply only the approved ones to
   `books/analytics-governance-gotchas.md`, and skip any symptom already covered by a row.

   Two things to get right, because both are the point of the book:

   - **Name the row by the symptom, not by our vocabulary.** A row headed by a rank or a
     cause key is a row the next person cannot find — see the book's own maintenance rules.
   - **Re-measure before writing a number.** A figure carried over from a ticket or an
     earlier session is exactly the stale fact the Status column exists to flag.
   - **Check the fix has not already shipped, before proposing any row.** For every row you
     add or update, fetch the live status of each ticket it cites, and run
     `git log origin/main --since="$as_of" -- $row_paths`. Set `$as_of` to the first day of
     the row's `state · as-of YYYY-MM` month (`2026-09-01`) and `$row_paths` to the files
     the row names (e.g. `packages/runbooks/scripts/python/analytics_event_health.py`);
     confirm with `ls $row_paths` that they exist, because a path that matches nothing also
     returns an empty log and reads as "no fix". A
     row whose ticket is closed, or whose problem a merged PR already fixed, is a warning
     about something that is fine, and that is worse than no row: delete or correct it
     instead. A handoff is built from a snapshot, so the console you ruled in can predate
     the fix. 2026-09-30: two rows were added for problems fixed the day before, and two
     more still cited a ticket that had closed unbuilt.

   If nothing came up, say so in one line and move on. A session with no new traps is the
   normal case.

   **Updates to this book happen only here, with a human in the loop.** The scheduled
   Monday/Thursday runs read the book (it is pasted into both judges' prompts — see
   `governance_gotchas.py`) and never write to it.
2. **Name one thing this run could delete.** Pick one component (a cause, a queue, a
   check, a Slack section, a doc) whose output changed no decision this session, and
   propose deleting it in the PR body with the evidence. One line is enough; "nothing" is
   an answer only when every component drove a ruling.
3. `git status` should show only the state this session changed:
   `instrumentation_data/instrumentation_gaps.json` (Queue A),
   `instrumentation_data/surface_drift.json` (Queue D), `monitored_events.yaml` (any
   dismissal, watchlist add/remove/keep, case 1 edit or `intents:` deletion), and
   `books/analytics-governance-gotchas.md` (step 1). Stage exactly those.

   **A Govern write produces no file change**, so an empty diff after a session of Govern
   writes is correct. Do not go looking for something to commit.
4. Invoke **`ship-pr`** to open one PR against `main`, titled for the run
   (`chore(governance): triage <run_date> — gap + watchlist + alignment review`). The body
   lists, per queue that had rows, what was accepted, dismissed (with reason), ticketed
   (with link) and deferred, plus:
   - **Every Govern write, by event** (Queue 0 `govern`, Queue D relabels as old -> new
     surface and display name, Queue E labels), with the code-removal proof each Queue 0
     write carried. A reader who only reads the diff will otherwise conclude it did not
     happen.
   - Every per-event ruling that has no store yet, and that the digest will raise it again.
   - Queue 0 causes sent to Diagnose, with what it concluded.
   - Queue A gaps handed to `instrument-analytics-event`, with the resulting event or PR.
   - Queue C: the gp-data-platform PR links, and any drafted `anchored_on` addition that
     has no ticket.
5. For each finding cleared, name the analytics guard rule that would have caught it at
   PR time, or `escaped`. A cause that escapes twice becomes a proposed guard rule in the
   same PR.

`ship-pr` handles the branch, pre-flight, delegate convergence and the check gate.
