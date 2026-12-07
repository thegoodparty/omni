# Diagnose: red/yellow health items

Turns "event X flatlined" into a classified cause, a named owner and a paste-ready
follow-up message. Read-only: no state-file, `monitored_events.yaml` or Amplitude writes.

Needs a resolved health report (SKILL.md, "The health report"); standalone, establish
`run_date` first via "Load the run". The whole diagnosis is read off `records`, so never
start it on a guessed report.

The report's `flagged` + `records` arrays are the input (each record carries
`anomaly` current/baseline, `last_seen_date`, `event_count_30d`, `call_site_count`,
`instrumented_pr`, `divergence`). Per flagged item, in order — each step narrows
what the next one has to explain:

0. **Read the recorded intent first.** Look up the event's intent records (Queue F:
   dated files in `docs/analytics-intents/` and legacy `intents:` rows in
   `monitored_events.yaml`) and its Govern status. A `retire_activity` or
   `successor` row, or a Govern `not in use`, already keeps a quiet event off the list,
   so a flagged event that has one is flagged for something else: a latch, firing after
   retirement, or a divergence. A `moved` or `relocated` row names where it fires now; an
   `added` or `changed` row dated near the cliff names the PR to read in step 3. Only
   reconstruct from git what no row says.
1. **Sibling-cliff comparison** (localizes the break). From `records`, print every
   event sharing the flagged event's name prefix (and family) with `last_seen_date`
   and 30d count. Events dying on the SAME date share one cause at their common
   surface; healthy siblings bound where the flow still works. A mid-funnel split
   (early steps alive, terminal steps dead same-day) reads as a break; a whole
   correlated cluster draining over days after a date reads as a rollout.
2. **Call-site check**. Resolve the registry entry (`analyticsHelper.ts` EVENTS map
   or `segment.types.ts`) to its trackEvent call site(s); confirm it's live at HEAD
   and note every condition gating it (flag cohorts, success-only paths, terminal
   guards). Don't trust `call_site_count` alone — read the site.
3. **Git archaeology at the cliff**. `git log` the call-site file AND its
   gating/routing code around the last_seen cliff (±1 week). No code change at the
   cliff moves suspicion to config, flags, or traffic — that's signal, not a dead end.
4. **Flag check** (`amp` CLI or the Experiment Management API, whichever the
   `amplitude-flag` skill's "Access" section finds). For every flag key the gating
   code references, look the flag up by key (that skill's "Find a flag's id by
   key") and compare its last-modified time against the cliff date (amp:
   `updated_at`; Management API: `lastModifiedAt`). Prod project is `694490`, dev
   is `703396` — read both; a prod rollout edit at the cliff is the usual smoking
   gun for intentional retirement.
5. **Owner attribution**. Commit author or the flag's last modifier (amp:
   `last_modified_by`). Before naming
   anyone in a draft, verify they're still at the org (recent commit activity, or
   just ask the reviewer) — a message addressed to someone who left is worse than
   no name.
6. **Classify and hand off.** Two verdicts:
   - **Genuine break** → lay out the evidence and offer to file a ClickUp ticket
     (Data backlog `901326391561`, payload rule in `queue-a-gaps.md`).
   - **Intentional retirement/supersession** → name the succeeding events, then
     recommend the follow-up by event kind. For **`analyticsHelper.ts`
     (Amplitude/client) events**: tell the reviewer to run the `event-metadata`
     skill afterwards (supersede by migration/generation when there's no 1:1
     successor) — surface the skill name as the next action, do NOT invoke it from
     inside the diagnosis. For **`segment.types.ts` (backend) events**,
     `event-metadata` is out of scope — instead, file a ClickUp ticket in the Data
     backlog (`901326391561`) describing the retirement and the successor events,
     and surface it to the verified owner for follow-up. Status writes stay
     human-confirmed.

   Either way, END with a draft follow-up Slack message: one block per finding,
   the question on the FIRST line, evidence after, recipient = the verified owner.
   Deliver it paste-ready: copy it with `pbcopy` where available (macOS), else
   write it to a file and give the path — and show the text either way. Never
   post it.

Its conclusions route through the queues' own disposition paths, a ticket, or the
reviewer's own follow-up message.
