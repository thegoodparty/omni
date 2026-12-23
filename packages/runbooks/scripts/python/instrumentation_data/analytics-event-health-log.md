# Analytics event-health log (DATA-1952)

Recent runs. `analytics_event_health.py` writes one dated section per run, newest at the
top (below this header), and keeps the last eight, so a flag can be tracked across passes:
active -> anomaly-flagged -> dormant. Older runs are in this file's git history. See
`books/monitor-analytics-event-health.md` for how to read and act on each section.

## Status legend

| Status | Code (provenance CSV) | Firing | Meaning |
| --- | --- | --- | --- |
| active | `retired_date` empty | fired in 30d | healthy |
| dormant | empty | quiet 30d | code still present but stopped firing; still intended? |
| deprecating | set | last fire on/before `retired_date`, within 30d window | being retired; in the holding window (includes fresh retirees whose pre-retirement traffic still sits in the 30d count) |
| orphaned_firing | set | last fire *after* `retired_date` (+ grace) | code removed but events still arrive; escalate |
| retired | set | quiet 30d+ | cleanly retired |
| code_unknown | no provenance row, or a blank one | any | auto-tracked, fired from outside this repo, or never built; anomaly-watched only |
| instrumented_never_observed | found in code, not retired | never seen | possible broken instrumentation |
| system | n/a | n/a | auto-tracked (`page`, `[Amplitude] …`); never a status flag |

Severity ranks (1 = loudest): 1 orphaned-firing / declared-not-in-use-still-firing · 2 anomaly
drop, active elevated · 3 anomaly drop, active/system · 4 intent divergence · 5 dormant
elevated · 6 instrumented-never-observed · 7 dormant (collapsed to a tail line).

## 2026-12-21

Basis: complete weeks before 2026-12-21. 790 events — active 340, retired 244, dormant 83, code_unknown 55, system 39, instrumented_never_observed 29. 130 flagged (71 priority in 6 cause(s), 59 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=win] | activated_serve_users | 2026-11-23 | 2.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Outreach - Phone Banking Call Logged[excluding product=win], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Outreach - Phone Banking Call Logged[excluding product=win] · Voter Outreach - Campaign Scheduled
- **declared not-in-use, still firing** — 1 event(s)
  Account - Pro Subscription Confirmed
- **anomaly drop** — 3 event(s)
  Contacts - Segment Updated · Outreach - Gate Banner Viewed · Voter Guide - Claim Profile Clicked
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 24 event(s) · elevated: 10DLC - Compliance Submission Blocked, Community Issues - Ask AI Started, Onboarding - Magic Link Sent, Payment - Completed, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Polls - Schedule Poll Completed, Robocall - Hold Failed, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Outreach - 10DLC Compliance Rejected
  10DLC - Compliance Submission Blocked · Community Issues - Ask AI Started · Onboarding - Magic Link Sent · Payment - Completed · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Polls - Schedule Poll Completed · Robocall - Hold Failed · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Outreach - 10DLC Compliance Rejected
- **instrumented, never observed** — 28 event(s) · elevated: Priorities - Report Back Sent, Serve Onboarding - Priorities Errored
  Account - Paid Plan Updated · Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Match Changed · Issue Capture - Memo Transcription Failed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (71)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=705 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=44 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=24; last_seen 2026-12-17; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Confirmed | active |  | 30d=1; last_seen 2026-12-04; PR https://github.com/thegoodparty/gp-api/pull/319 | declared not-in-use but still firing |
| 4 anomaly drop, active | Outreach - Gate Banner Viewed | active |  | 30d=94; week 1 vs base 29.2; last_seen 2026-12-20 |  |
| 4 anomaly drop, active | Contacts - Segment Updated | active |  | 30d=67; week 1 vs base 30.0; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-webapp/pull/958 |  |
| 4 anomaly drop, active | Voter Guide - Claim Profile Clicked | code_unknown |  | 30d=8; week 3 vs base 88.5; last_seen 2026-12-20 |  |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | retired |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | retired |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Payment - Completed | dormant | yes | 30d=0; last_seen 2026-08-27; PR https://github.com/thegoodparty/gp-webapp/pull/1113 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Schedule Poll Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Onboarding - Magic Link Sent | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Robocall - Hold Failed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Voter Outreach - 10DLC Compliance Rejected | dormant | yes | 30d=0; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/974 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Account - Paid Plan Updated | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3919 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (59)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Polls - Schedule Poll Viewed · Polls - Poll Results Issue Details Viewed · P2P Upgrade - Modal: Modal Shown · Win - Opponent Standout Action Clicked · Polls - Poll Question Viewed · Outreach - Door Knocking Route Build Failed · Pro Upgrade - SMS Cutoff Notice Completed · Contacts - Segment Deleted · Polls - Low Confidence Modal Clicked · Dashboard - Campaign Plan: Plan Downloaded · Polls - Expand Poll Recommendations Completed · Polls - Poll Preview Completed · Profile - Running Against: Click Add New · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Candidate Website - Continued · Profile - Running Against: Submit Add New · Robocall - Send Failed · Pro Upgrade - SMS Cutoff Notice Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · Polls - Expand Poll Review Viewed · Chief Of Staff - Link Fetch Failed · Ordinances - Draft Details Downloaded · question_complete · Contacts - Segment Created · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Team - Member Removed · P2P Upgrade - Modal: Click Button · Polls - Add Image Viewed · Profile - Running Against: Click Edit · Polls - Audience Selection Completed · Robocall - Reminder · Profile - Running Against: Click Save · P2P Upgrade - Modal: Exit · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Click Delete · Community Issues - Prioritize Clicked · Robocall - Canceled · Campaign Manager - Prompt Card Action Taken · Chief Of Staff - Citation Opened · Briefing Assistant - Agenda Submission Failed · Community Issues - Run Poll Clicked · Profile - Policy Priorities: Submit Delete · Profile - Policy Priorities: Cancel Delete · Briefing Assistant - Attachment Clicked · Voter Outreach - Recommended List Failed · Ordinances - Draft Details Status Updated · Constituent Data - List Boundary Saved · Constituent Data - Note Added · Polls - Constituent Data Unavailable Viewed · Dashboard - Campaign Plan: Plan Shared · Ordinances - Draft Chat Opened · Outreach - Door Knocking Not A Voter Reason Set · Voter Data - Activity List Created

**Too new to judge (1)**: instrumented in the last 30 days and not fired yet, so not flagged: Outreach - Opt Out List User Added

### Changes since last run

- new: Account - Paid Plan Updated, Candidate Website - Continued, Contacts - Segment Deleted, Outreach - Gate Banner Viewed, Win - Opponent Standout Action Clicked
- escalated: none
- resolved: Chief Of Staff - Task Completed, Constituent Data - Follow Up Changed, Outreach - Phone Banking Call Sheet Downloaded, Priorities - Plan Completed, Priorities - Priority Archived, Voter Data - Contact Status Changed, Voter Outreach - Free Texts Offer Redeemed
- still open: 125 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 557/722 (77%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Campaign Plan - Send Reminder Triggered · Campaign Plan - Task Rescheduled · Chief Of Staff - Task Viewed · Contacts - Civic Panel Invite Approved · Contacts - Civic Panel Membership Changed · Contacts - Civic Panel Status Changed · Contacts - Civic Panel Wave Sent · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Polls - Poll Created · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - First Focus Completed · Serve Onboarding - First Focus Viewed · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Recap Completed · Serve Onboarding - Recap Viewed · Serve Onboarding - Residents Completed · Serve Onboarding - Residents Viewed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Serve Onboarding - You Won Completed · Serve Onboarding - You Won Viewed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 127 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

54 new event(s) in watched families with no question; see the JSON report.

### Labels

8 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Serve Outreach - Results Ready | no_product_label | other | 2026-12-15 |
| Outreach Payment - Receipt | no_product_label | other | 2026-12-14 |
| Email - Send Completed | no_product_label | other | 2026-12-11 |
| Email - Draft Completed | no_product_label | other | 2026-12-03 |
| Team - Role Changed | no_product_label | other | 2026-12-02 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
| Priorities - Outreach Proposed | no_product_label | other | 2026-11-03 |
| Chief Of Staff - Task Viewed | no_product_label | other | 2026-10-25 |

## 2026-12-17

Basis: complete weeks before 2026-12-14. 789 events — active 339, retired 244, dormant 83, code_unknown 54, system 39, instrumented_never_observed 30. 132 flagged (74 priority in 6 cause(s), 58 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=win] | activated_serve_users | 2026-11-23 | 2.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Outreach - Phone Banking Call Logged[excluding product=win], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Outreach - Phone Banking Call Logged[excluding product=win] · Voter Outreach - Campaign Scheduled
- **declared not-in-use, still firing** — 1 event(s)
  Account - Pro Subscription Confirmed
- **anomaly drop** — 5 event(s) · elevated: Voter Data - Contact Status Changed
  Contacts - Segment Updated · Outreach - Phone Banking Call Sheet Downloaded · Voter Data - Contact Status Changed · Voter Guide - Claim Profile Clicked · Voter Outreach - Free Texts Offer Redeemed
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 25 event(s) · elevated: 10DLC - Compliance Submission Blocked, Chief Of Staff - Task Completed, Community Issues - Ask AI Started, Onboarding - Magic Link Sent, Payment - Completed, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Polls - Schedule Poll Completed, Robocall - Hold Failed, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Outreach - 10DLC Compliance Rejected
  10DLC - Compliance Submission Blocked · Chief Of Staff - Task Completed · Community Issues - Ask AI Started · Onboarding - Magic Link Sent · Payment - Completed · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Polls - Schedule Poll Completed · Robocall - Hold Failed · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Outreach - 10DLC Compliance Rejected
- **instrumented, never observed** — 28 event(s) · elevated: Priorities - Plan Completed, Priorities - Report Back Sent, Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Match Changed · Issue Capture - Memo Transcription Failed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Plan Completed · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (74)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=412 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=39 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=32; last_seen 2026-12-14; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Confirmed | active |  | 30d=1; last_seen 2026-12-04; PR https://github.com/thegoodparty/gp-api/pull/319 | declared not-in-use but still firing |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Status Changed | active | yes | 30d=1; week 1 vs base 99.2; last_seen 2026-12-07 |  |
| 4 anomaly drop, active | Contacts - Segment Updated | active |  | 30d=67; week 1 vs base 30.0; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-webapp/pull/958 |  |
| 4 anomaly drop, active | Voter Guide - Claim Profile Clicked | code_unknown |  | 30d=6; week 2 vs base 127.2; last_seen 2026-12-14 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=4; week 1 vs base 20.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=1; week 1 vs base 34.5; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | retired |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | retired |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Chief Of Staff - Task Completed | dormant | yes | 30d=0; last_seen 2026-11-15; PR https://github.com/thegoodparty/omni/pull/2692 |  |
| 6 dormant (elevated) | Payment - Completed | dormant | yes | 30d=0; last_seen 2026-08-27; PR https://github.com/thegoodparty/gp-webapp/pull/1113 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Schedule Poll Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Onboarding - Magic Link Sent | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Robocall - Hold Failed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Voter Outreach - 10DLC Compliance Rejected | dormant | yes | 30d=0; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/974 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (58)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Polls - Schedule Poll Viewed · Polls - Poll Results Issue Details Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Pro Upgrade - SMS Cutoff Notice Completed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Dashboard - Campaign Plan: Plan Downloaded · Polls - Expand Poll Recommendations Completed · Community Issues - Prioritize Clicked · Polls - Poll Preview Completed · Profile - Running Against: Click Add New · Robocall - Canceled · Campaign Manager - Prompt Card Action Taken · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Robocall - Send Failed · Profile - Running Against: Submit Add New · Pro Upgrade - SMS Cutoff Notice Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · Polls - Expand Poll Review Viewed · Chief Of Staff - Link Fetch Failed · Ordinances - Draft Details Downloaded · question_complete · Contacts - Segment Created · Payment - Review and Pay Screen Viewed · Candidate Website - Purchased domain · P2P Upgrade - Modal: Click Button · Polls - Add Image Viewed · Profile - Running Against: Click Edit · Polls - Audience Selection Completed · Robocall - Reminder · Profile - Running Against: Click Save · P2P Upgrade - Modal: Exit · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Submit Delete · Briefing Assistant - Attachment Clicked · Ordinances - Draft Details Status Updated · Constituent Data - List Boundary Saved · Chief Of Staff - Citation Opened · Briefing Assistant - Agenda Submission Failed · Community Issues - Run Poll Clicked · Profile - Policy Priorities: Cancel Delete · Outreach - Door Knocking Route Build Failed · Voter Outreach - Recommended List Failed · Constituent Data - Note Added · Team - Member Removed · Polls - Constituent Data Unavailable Viewed · Outreach - Door Knocking Not A Voter Reason Set · Constituent Data - Follow Up Changed · Dashboard - Campaign Plan: Plan Shared · Priorities - Priority Archived · Voter Data - Activity List Created · Ordinances - Draft Chat Opened

**Too new to judge (2)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Outreach - Opt Out List User Added

### Changes since last run

- new: Campaign Manager - Prompt Card Action Taken, Chief Of Staff - Task Completed, Community Issues - Prioritize Clicked, Community Issues - Run Poll Clicked, Dashboard - Campaign Plan: Plan Downloaded
- escalated: none
- resolved: Issue Capture - Synthesis Requested, Issue Capture - Theme Viewed, Priorities - Get Answers Clicked, Robocall - Receipt
- still open: 127 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 556/720 (77%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Campaign Plan - Send Reminder Triggered · Campaign Plan - Task Rescheduled · Chief Of Staff - Task Viewed · Contacts - Civic Panel Invite Approved · Contacts - Civic Panel Membership Changed · Contacts - Civic Panel Status Changed · Contacts - Civic Panel Wave Sent · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Polls - Poll Created · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - First Focus Completed · Serve Onboarding - First Focus Viewed · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Recap Completed · Serve Onboarding - Recap Viewed · Serve Onboarding - Residents Completed · Serve Onboarding - Residents Viewed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Serve Onboarding - You Won Completed · Serve Onboarding - You Won Viewed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 126 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

51 new event(s) in watched families with no question; see the JSON report.

### Labels

8 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Serve Outreach - Results Ready | no_product_label | other | 2026-12-15 |
| Outreach Payment - Receipt | no_product_label | other | 2026-12-14 |
| Email - Send Completed | no_product_label | other | 2026-12-11 |
| Email - Draft Completed | no_product_label | other | 2026-12-03 |
| Team - Role Changed | no_product_label | other | 2026-12-02 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
| Priorities - Outreach Proposed | no_product_label | other | 2026-11-03 |
| Chief Of Staff - Task Viewed | no_product_label | other | 2026-10-25 |

## 2026-12-14

Basis: complete weeks before 2026-12-14. 787 events — active 340, retired 244, dormant 80, code_unknown 52, system 39, instrumented_never_observed 32. 131 flagged (76 priority in 6 cause(s), 55 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=win] | activated_serve_users | 2026-11-23 | 2.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Outreach - Phone Banking Call Logged[excluding product=win], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Outreach - Phone Banking Call Logged[excluding product=win] · Voter Outreach - Campaign Scheduled
- **declared not-in-use, still firing** — 1 event(s)
  Account - Pro Subscription Confirmed
- **anomaly drop** — 5 event(s) · elevated: Voter Data - Contact Status Changed
  Contacts - Segment Updated · Outreach - Phone Banking Call Sheet Downloaded · Voter Data - Contact Status Changed · Voter Guide - Claim Profile Clicked · Voter Outreach - Free Texts Offer Redeemed
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 25 event(s) · elevated: 10DLC - Compliance Submission Blocked, Community Issues - Ask AI Started, Onboarding - Magic Link Sent, Payment - Completed, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Polls - Schedule Poll Completed, Robocall - Hold Failed, Robocall - Receipt, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Outreach - 10DLC Compliance Rejected
  10DLC - Compliance Submission Blocked · Community Issues - Ask AI Started · Onboarding - Magic Link Sent · Payment - Completed · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Polls - Schedule Poll Completed · Robocall - Hold Failed · Robocall - Receipt · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Outreach - 10DLC Compliance Rejected
- **instrumented, never observed** — 30 event(s) · elevated: Priorities - Plan Completed, Priorities - Report Back Sent, Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Match Changed · Issue Capture - Memo Transcription Failed · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (76)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=414 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=50 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=32; last_seen 2026-12-12; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=10 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Confirmed | active |  | 30d=1; last_seen 2026-12-04; PR https://github.com/thegoodparty/gp-api/pull/319 | declared not-in-use but still firing |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Status Changed | active | yes | 30d=1; week 1 vs base 111.8; last_seen 2026-12-07 |  |
| 4 anomaly drop, active | Contacts - Segment Updated | active |  | 30d=67; week 1 vs base 30.0; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-webapp/pull/958 |  |
| 4 anomaly drop, active | Voter Guide - Claim Profile Clicked | code_unknown |  | 30d=5; week 2 vs base 127.2; last_seen 2026-12-09 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=4; week 1 vs base 20.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=1; week 1 vs base 39.8; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | retired |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | retired |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Polls - Schedule Poll Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Onboarding - Magic Link Sent | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Robocall - Receipt | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/1557 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Voter Outreach - 10DLC Compliance Rejected | dormant | yes | 30d=0; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/974 |  |
| 6 dormant (elevated) | Payment - Completed | dormant | yes | 30d=0; last_seen 2026-08-27; PR https://github.com/thegoodparty/gp-webapp/pull/1113 |  |
| 6 dormant (elevated) | Robocall - Hold Failed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2928 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (55)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Polls - Poll Results Issue Details Viewed · Polls - Schedule Poll Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Pro Upgrade - SMS Cutoff Notice Completed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Profile - Running Against: Click Add New · Polls - Poll Preview Completed · Ordinances - Draft Details Status Updated · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Constituent Data - List Boundary Saved · Profile - Running Against: Submit Add New · Robocall - Send Failed · Pro Upgrade - SMS Cutoff Notice Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · question_complete · Chief Of Staff - Link Fetch Failed · Contacts - Segment Created · Candidate Website - Purchased domain · P2P Upgrade - Modal: Click Button · Constituent Data - Follow Up Changed · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Polls - Audience Selection Completed · P2P Upgrade - Modal: Exit · Profile - Running Against: Click Save · Voter Outreach - 10DLC Compliance PIN Resent · Voter Data - Activity List Created · Polls - Constituent Data Unavailable Viewed · Profile - Policy Priorities: Submit Delete · Outreach - Door Knocking Route Build Failed · Polls - Expand Poll Recommendations Viewed · Ordinances - Draft Details Downloaded · Briefing Assistant - Attachment Clicked · Polls - Expand Poll Recommendations Completed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Voter Outreach - Recommended List Failed · Robocall - Canceled · Robocall - Reminder · Briefing Assistant - Agenda Submission Failed · Profile - Policy Priorities: Cancel Delete · Issue Capture - Synthesis Requested · Team - Member Removed · Outreach - Door Knocking Not A Voter Reason Set · Dashboard - Campaign Plan: Plan Shared · Chief Of Staff - Citation Opened · Ordinances - Draft Chat Opened · Priorities - Priority Archived · Constituent Data - Note Added

**Too new to judge (2)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Outreach - Opt Out List User Added

### Changes since last run

- new: Contacts - Segment Created, Contacts - Segment Updated, Voter Data - Contact Status Changed, Voter Outreach - 10DLC Compliance Rejected
- escalated: AI Assistant - Response Completed, AI Assistant - Response Failed, Pro Upgrade - SMS Cutoff Notice Viewed
- resolved: Contacts - Import Failed, Contacts - Import Undone, Email - Send Completed, Outreach - SMS Cutoff Notice Viewed, Pro Upgrade - Committee Check Page: Hover "EIN number" help, Robocall - Hold Placed, Settings - Delete Account: Cancel Delete, Voter Data - Contact Searched
- still open: 124 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 554/716 (77%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Campaign Plan - Send Reminder Triggered · Campaign Plan - Task Rescheduled · Chief Of Staff - Task Viewed · Contacts - Civic Panel Invite Approved · Contacts - Civic Panel Membership Changed · Contacts - Civic Panel Status Changed · Contacts - Civic Panel Wave Sent · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Polls - Poll Created · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - First Focus Completed · Serve Onboarding - First Focus Viewed · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Recap Completed · Serve Onboarding - Recap Viewed · Serve Onboarding - Residents Completed · Serve Onboarding - Residents Viewed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Serve Onboarding - You Won Completed · Serve Onboarding - You Won Viewed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 124 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

50 new event(s) in watched families with no question; see the JSON report.

### Labels

7 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Email - Send Completed | no_product_label | other | 2026-12-11 |
| Email - Draft Completed | no_product_label | other | 2026-12-03 |
| Team - Role Changed | no_product_label | other | 2026-12-02 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
| Priorities - Outreach Proposed | no_product_label | other | 2026-11-03 |
| Chief Of Staff - Task Viewed | no_product_label | other | 2026-10-25 |
| Campaign Manager - Prompt Card Action Taken | no_product_label | other | 2026-10-09 |

## 2026-12-10

Basis: complete weeks before 2026-12-07. 774 events — active 335, retired 242, dormant 80, code_unknown 40, system 39, instrumented_never_observed 36, deprecating 2. 135 flagged (80 priority in 6 cause(s), 55 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=win] | activated_serve_users | 2026-11-23 | 2.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Outreach - Phone Banking Call Logged[excluding product=win], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Outreach - Phone Banking Call Logged[excluding product=win] · Voter Outreach - Campaign Scheduled
- **declared not-in-use, still firing** — 1 event(s)
  Account - Pro Subscription Confirmed
- **anomaly drop** — 5 event(s) · elevated: Voter Data - Contact Searched
  Outreach - Phone Banking Call Sheet Downloaded · Pro Upgrade - SMS Cutoff Notice Viewed · Voter Data - Contact Searched · Voter Guide - Claim Profile Clicked · Voter Outreach - Free Texts Offer Redeemed
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 25 event(s) · elevated: 10DLC - Compliance Submission Blocked, Community Issues - Ask AI Started, Onboarding - Magic Link Sent, Payment - Completed, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Polls - Schedule Poll Completed, Robocall - Hold Failed, Robocall - Hold Placed, Robocall - Receipt, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed
  10DLC - Compliance Submission Blocked · Community Issues - Ask AI Started · Onboarding - Magic Link Sent · Payment - Completed · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Polls - Schedule Poll Completed · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed
- **instrumented, never observed** — 34 event(s) · elevated: Priorities - Plan Completed, Priorities - Report Back Sent, Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Import Failed · Contacts - Import Undone · Contacts - Match Changed · Email - Send Completed · Issue Capture - Memo Transcription Failed · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (80)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=327 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=31; last_seen 2026-12-08; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=29 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=10 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Confirmed | active |  | 30d=1; last_seen 2026-12-04; PR https://github.com/thegoodparty/gp-api/pull/319 | declared not-in-use but still firing |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Searched | active | yes | 30d=72; week 1 vs base 74.2; last_seen 2026-12-07 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=4; week 1 vs base 20.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Voter Guide - Claim Profile Clicked | code_unknown |  | 30d=3; week 3 vs base 129.2; last_seen 2026-12-06 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=1; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=1; week 1 vs base 44.0; last_seen 2026-12-07; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Robocall - Hold Placed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Payment - Completed | dormant | yes | 30d=0; last_seen 2026-08-27; PR https://github.com/thegoodparty/gp-webapp/pull/1113 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Polls - Schedule Poll Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Onboarding - Magic Link Sent | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Robocall - Hold Failed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Robocall - Receipt | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/1557 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Import Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3612 |  |
| 7 instrumented, never observed | Contacts - Import Undone | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3613 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Email - Send Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3330 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2928 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (55)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Settings - Delete Account: Cancel Delete · Polls - Poll Results Issue Details Viewed · Polls - Schedule Poll Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Outreach - Door Knocking Route Build Failed · Pro Upgrade - SMS Cutoff Notice Completed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Polls - Poll Preview Completed · Robocall - Canceled · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Ordinances - Draft Details Status Updated · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Robocall - Send Failed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · Chief Of Staff - Link Fetch Failed · Ordinances - Draft Details Downloaded · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · P2P Upgrade - Modal: Click Button · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Polls - Audience Selection Completed · Robocall - Reminder · P2P Upgrade - Modal: Exit · Profile - Running Against: Click Save · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Submit Delete · Chief Of Staff - Citation Opened · Briefing Assistant - Agenda Submission Failed · Briefing Assistant - Attachment Clicked · Voter Outreach - Recommended List Failed · Constituent Data - List Boundary Saved · Team - Member Removed · Voter Data - Activity List Created · Polls - Constituent Data Unavailable Viewed · Priorities - Priority Archived · Issue Capture - Synthesis Requested · Constituent Data - Follow Up Changed · Outreach - Door Knocking Not A Voter Reason Set · Dashboard - Campaign Plan: Plan Shared · Profile - Policy Priorities: Cancel Delete · Constituent Data - Note Added · Ordinances - Draft Chat Opened

**Too new to judge (2)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Contacts - Civic Panel Wave Errored

### Changes since last run

- new: Ordinances - Draft Details Downloaded
- escalated: Voter Outreach - Free Texts Offer Redeemed
- resolved: Briefing Assistant - Feedback Completed, Contacts - Segment Updated, Pro Upgrade - Verification Submitted Viewed, Voter Data - Contact Status Changed, Voter Data - Note Added
- still open: 133 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 554/699 (79%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Campaign Plan - Send Reminder Triggered · Campaign Plan - Task Rescheduled · Chief Of Staff - Task Viewed · Contacts - Civic Panel Invite Approved · Contacts - Civic Panel Membership Changed · Contacts - Civic Panel Status Changed · Contacts - Civic Panel Wave Sent · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Polls - Poll Created · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 115 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

38 new event(s) in watched families with no question; see the JSON report.

### Labels

6 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Email - Draft Completed | no_product_label | other | 2026-12-03 |
| Team - Role Changed | no_product_label | other | 2026-12-02 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
| Priorities - Outreach Proposed | no_product_label | other | 2026-11-03 |
| Chief Of Staff - Task Viewed | no_product_label | other | 2026-10-25 |
| Campaign Manager - Prompt Card Action Taken | no_product_label | other | 2026-10-09 |

## 2026-12-07

Basis: complete weeks before 2026-12-07. 774 events — active 330, retired 242, dormant 84, code_unknown 40, system 39, instrumented_never_observed 37, deprecating 2. 139 flagged (82 priority in 6 cause(s), 57 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=win] | activated_serve_users | 2026-11-23 | 2.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Outreach - Phone Banking Call Logged[excluding product=win], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Outreach - Phone Banking Call Logged[excluding product=win] · Voter Outreach - Campaign Scheduled
- **declared not-in-use, still firing** — 1 event(s)
  Account - Pro Subscription Confirmed
- **anomaly drop** — 5 event(s) · elevated: Voter Data - Contact Searched
  Outreach - Phone Banking Call Sheet Downloaded · Pro Upgrade - SMS Cutoff Notice Viewed · Pro Upgrade - Verification Submitted Viewed · Voter Data - Contact Searched · Voter Guide - Claim Profile Clicked
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 27 event(s) · elevated: 10DLC - Compliance Submission Blocked, Community Issues - Ask AI Started, Onboarding - Magic Link Sent, Payment - Completed, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Polls - Schedule Poll Completed, Robocall - Hold Failed, Robocall - Hold Placed, Robocall - Receipt, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Data - Contact Status Changed, Voter Data - Note Added
  10DLC - Compliance Submission Blocked · Community Issues - Ask AI Started · Onboarding - Magic Link Sent · Payment - Completed · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Polls - Schedule Poll Completed · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Data - Contact Status Changed · Voter Data - Note Added
- **instrumented, never observed** — 34 event(s) · elevated: Priorities - Plan Completed, Priorities - Report Back Sent, Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Import Failed · Contacts - Import Undone · Contacts - Match Changed · Email - Send Completed · Issue Capture - Memo Transcription Failed · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (82)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=327 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=37 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=28; last_seen 2026-12-02; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=10 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Confirmed | active |  | 30d=1; last_seen 2026-12-04; PR https://github.com/thegoodparty/gp-api/pull/319 | declared not-in-use but still firing |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Searched | active | yes | 30d=39; week 1 vs base 74.2; last_seen 2026-11-29 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=6; week 1 vs base 20.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Pro Upgrade - Verification Submitted Viewed | active |  | 30d=3; week 1 vs base 21.0; last_seen 2026-11-25 |  |
| 4 anomaly drop, active | Voter Guide - Claim Profile Clicked | code_unknown |  | 30d=3; week 3 vs base 129.2; last_seen 2026-12-03 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=1; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Robocall - Hold Placed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Payment - Completed | dormant | yes | 30d=0; last_seen 2026-08-27; PR https://github.com/thegoodparty/gp-webapp/pull/1113 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Voter Data - Contact Status Changed | dormant | yes | 30d=0; last_seen 2026-11-04 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Polls - Schedule Poll Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Onboarding - Magic Link Sent | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Robocall - Hold Failed | dormant | yes | 30d=0; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/1529 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Robocall - Receipt | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/1557 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Voter Data - Note Added | dormant | yes | 30d=0; last_seen 2026-10-29 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-11-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Import Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3612 |  |
| 7 instrumented, never observed | Contacts - Import Undone | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3613 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Email - Send Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3330 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2928 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (57)** — code present, 0 fires/30d, not elevated: Contacts - Segment Updated · Polls - Audience Selection Viewed · Polls - Add Image Completed · Settings - Delete Account: Cancel Delete · Polls - Poll Results Issue Details Viewed · Polls - Schedule Poll Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Outreach - Door Knocking Route Build Failed · Pro Upgrade - SMS Cutoff Notice Completed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Polls - Poll Preview Completed · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Robocall - Send Failed · Polls - Expand Poll Review Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · question_complete · Chief Of Staff - Link Fetch Failed · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Briefing Assistant - Feedback Completed · Team - Member Removed · P2P Upgrade - Modal: Click Button · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Polls - Audience Selection Completed · Robocall - Reminder · P2P Upgrade - Modal: Exit · Profile - Running Against: Click Save · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Submit Delete · Voter Outreach - Free Texts Offer Redeemed · Briefing Assistant - Attachment Clicked · Ordinances - Draft Details Status Updated · Constituent Data - List Boundary Saved · Chief Of Staff - Citation Opened · Briefing Assistant - Agenda Submission Failed · Profile - Policy Priorities: Cancel Delete · Voter Outreach - Recommended List Failed · Polls - Constituent Data Unavailable Viewed · Dashboard - Campaign Plan: Plan Shared · Robocall - Canceled · Outreach - Door Knocking Not A Voter Reason Set · Constituent Data - Follow Up Changed · Constituent Data - Note Added · Voter Data - Activity List Created · Priorities - Priority Archived · Issue Capture - Synthesis Requested · Ordinances - Draft Chat Opened

**Too new to judge (3)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Contacts - Civic Panel Wave Errored · Outreach - SMS Message Updated

### Changes since last run

- new: 18 (see flagged table)
- escalated: Account - Pro Subscription Confirmed, Voter Outreach - Free Texts Offer Redeemed
- resolved: 10DLC - Schedule Banner Clicked, Issue Capture - Memo Auto Confirmed, Issue Capture - Memo Queued Offline, Issue Capture - Memo Skipped, Issue Capture - Memo Uploaded, Outreach - Campaign Completed, Outreach - Door Knocking Door Logged[excluding product=serve], Outreach - Phone Banking Call List Created, Outreach - Phone Banking Contact Viewed, Pro Upgrade - EIN: Click email me these steps, Voter Data - Contact Viewed, Voter Guide - Show More Clicked, Voter Outreach - Campaign Approved
- still open: 119 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 553/698 (79%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Campaign Plan - Send Reminder Triggered · Campaign Plan - Task Rescheduled · Chief Of Staff - Task Viewed · Contacts - Civic Panel Invite Approved · Contacts - Civic Panel Membership Changed · Contacts - Civic Panel Status Changed · Contacts - Civic Panel Wave Sent · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Polls - Poll Created · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 115 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

39 new event(s) in watched families with no question; see the JSON report.

### Labels

6 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Email - Draft Completed | no_product_label | other | 2026-12-03 |
| Team - Role Changed | no_product_label | other | 2026-12-02 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
| Priorities - Outreach Proposed | no_product_label | other | 2026-11-03 |
| Chief Of Staff - Task Viewed | no_product_label | other | 2026-10-25 |
| Campaign Manager - Prompt Card Action Taken | no_product_label | other | 2026-10-09 |

## 2026-12-03

Basis: complete weeks before 2026-11-30. 770 events — active 338, retired 240, dormant 73, instrumented_never_observed 40, system 39, code_unknown 36, deprecating 4. 134 flagged (80 priority in 5 cause(s), 54 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=serve] | win_activated_users | 2026-11-02 | 367.0 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Voter Outreach - Campaign Scheduled
- **anomaly drop** — 11 event(s) · elevated: 10DLC - Schedule Banner Clicked, Outreach - Campaign Completed, Voter Data - Contact Viewed, Voter Outreach - Campaign Approved
  10DLC - Schedule Banner Clicked · Outreach - Campaign Completed · Outreach - Phone Banking Call List Created · Outreach - Phone Banking Call Sheet Downloaded · Outreach - Phone Banking Contact Viewed · Pro Upgrade - SMS Cutoff Notice Viewed · Pro Upgrade - Verification Submitted Viewed · Voter Data - Contact Viewed · Voter Guide - Show More Clicked · Voter Outreach - Campaign Approved · Voter Outreach - Free Texts Offer Redeemed
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 19 event(s) · elevated: 10DLC - Compliance Submission Blocked, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Data - Note Added
  10DLC - Compliance Submission Blocked · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Data - Note Added
- **instrumented, never observed** — 35 event(s) · elevated: Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Match Changed · Email - Send Completed · Issue Capture - Memo Auto Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Transcription Failed · Issue Capture - Memo Uploaded · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (80)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=59 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=48 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=47; week 3 vs base 121.5; last_seen 2026-12-01; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=22 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 3 anomaly drop, active (elevated) | Outreach - Campaign Completed | active | yes | 30d=182; week 6 vs base 178.2; last_seen 2026-12-01 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Viewed | active | yes | 30d=180; week 2 vs base 79.8; last_seen 2026-11-29 |  |
| 3 anomaly drop, active (elevated) | 10DLC - Schedule Banner Clicked | active | yes | 30d=37; week 1 vs base 36.0; last_seen 2026-11-29; PR https://github.com/thegoodparty/omni/pull/3093 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Campaign Approved | active | yes | 30d=6; week 1 vs base 89.8; last_seen 2026-11-25; PR https://github.com/thegoodparty/omni/pull/1642 |  |
| 4 anomaly drop, active | Voter Guide - Show More Clicked | code_unknown |  | 30d=1799; week 53 vs base 1181.5; last_seen 2026-12-01 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Contact Viewed | active |  | 30d=431; week 65 vs base 3744.8; last_seen 2026-11-26; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=14; week 2 vs base 41.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call List Created | active |  | 30d=12; week 1 vs base 28.8; last_seen 2026-11-30 |  |
| 4 anomaly drop, active | Pro Upgrade - Verification Submitted Viewed | active |  | 30d=3; week 1 vs base 21.0; last_seen 2026-11-25 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=2; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=1; week 1 vs base 48.5; last_seen 2026-11-06; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Voter Data - Note Added | dormant | yes | 30d=0; week 1 vs base 38.8; last_seen 2026-10-29 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Email - Send Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3330 |  |
| 7 instrumented, never observed | Issue Capture - Memo Auto Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Queued Offline | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Uploaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2928 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (54)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Polls - Poll Results Issue Details Viewed · Polls - Schedule Poll Viewed · Account - Pro Subscription Confirmed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Polls - Schedule Poll Completed · Polls - Poll Preview Completed · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Team - Member Removed · P2P Upgrade - Modal: Click Button · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Polls - Audience Selection Completed · Robocall - Reminder · P2P Upgrade - Modal: Exit · Profile - Running Against: Click Save · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Submit Delete · Pro Upgrade - EIN: Click email me these steps · Settings - Delete Account: Cancel Delete · Payment - Completed · Briefing Assistant - Attachment Clicked · Ordinances - Draft Details Status Updated · Briefing Assistant - Feedback Completed · Briefing Assistant - Agenda Submission Failed · Profile - Policy Priorities: Cancel Delete · Outreach - Door Knocking Route Build Failed · Issue Capture - Memo Skipped · Voter Data - Activity List Created · Polls - Constituent Data Unavailable Viewed · Dashboard - Campaign Plan: Plan Shared · Constituent Data - List Boundary Saved · Outreach - Door Knocking Not A Voter Reason Set · Chief Of Staff - Citation Opened · Voter Outreach - Recommended List Failed · Constituent Data - Note Added · Issue Capture - Synthesis Requested · Ordinances - Draft Chat Opened

**Too new to judge (5)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Contacts - Civic Panel Wave Errored · Contacts - Import Failed · Contacts - Import Undone · Outreach - SMS Message Updated

### Changes since last run

- new: Briefing Assistant - Agenda Submission Failed, Briefing Assistant - Feedback Completed, Ordinances - Draft Chat Opened, Pro Upgrade - EIN: Click email me these steps, Robocall - Reminder
- escalated: none
- resolved: Outreach - Door Knocking Door Logged, Polls - Poll Bias Detection Shown, Polls - Poll Created, Priorities - Results Viewed
- still open: 129 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 550/691 (80%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 118 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

42 new event(s) in watched families with no question; see the JSON report.

### Labels

40 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Contacts - Civic Panel Milestone Reached | product_label_conflict | win_contacts | 2026-11-12 |
| Contacts - Civic Panel Invite Review Dismissed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Review Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Submitted | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Completed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Briefings - Click Download | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Not Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Briefing Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Click Read Full Briefing | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Issue Detail Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
(25 more; see the JSON report.)

### Watchlist removals

15 watched event(s) retired in code. Remove each `events:` row in triage, or record a `kept:` row to keep watching it:

| event | retired |
|---|---|
| onboarding_complete | 2026-05-05 |
| Onboarding - Ballot Status Completed | 2026-07-13 |
| Onboarding - Candidate Affiliation Completed | 2026-07-13 |
| Onboarding - Candidate Pledge Completed | 2026-07-13 |
| Onboarding - Know Your Voters Completed | 2026-07-13 |
| Onboarding - Office Selection Completed | 2026-07-13 |
| Onboarding - Party Selection Completed | 2026-07-13 |
| Onboarding - Path To Victory Completed | 2026-07-13 |
| Onboarding - Pledge Completed | 2026-07-13 |
| Onboarding - Welcome Completed | 2026-07-13 |
| Pro Upgrade - Splash Page: Click upgrade | 2026-07-13 |
| Schedule Text Campaign: Submit | 2026-07-13 |
| Voter Outreach - Phone Banking Call Sheet Downloaded | 2026-09-29 |
| Onboarding - User Created | 2026-10-09 |
| Pro Upgrade - Texting Setup Banner: Click Start | 2026-10-21 |

## 2026-11-30

Basis: complete weeks before 2026-11-30. 770 events — active 340, retired 240, dormant 70, instrumented_never_observed 41, system 39, code_unknown 36, deprecating 4. 133 flagged (83 priority in 5 cause(s), 50 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=serve] | win_activated_users | 2026-11-02 | 367.0 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Voter Outreach - Campaign Scheduled
- **anomaly drop** — 12 event(s) · elevated: 10DLC - Schedule Banner Clicked, Outreach - Campaign Completed, Outreach - Door Knocking Door Logged, Voter Data - Contact Viewed, Voter Outreach - Campaign Approved
  10DLC - Schedule Banner Clicked · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call List Created · Outreach - Phone Banking Call Sheet Downloaded · Outreach - Phone Banking Contact Viewed · Pro Upgrade - SMS Cutoff Notice Viewed · Pro Upgrade - Verification Submitted Viewed · Voter Data - Contact Viewed · Voter Guide - Show More Clicked · Voter Outreach - Campaign Approved · Voter Outreach - Free Texts Offer Redeemed
- **intent divergence** — 10 event(s) · elevated: Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - Banner Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - EIN: Hover help · Pro Upgrade - Texting Setup Banner Viewed · Pro Upgrade - Texting Setup Banner: Click Start · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 20 event(s) · elevated: 10DLC - Compliance Submission Blocked, Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Data - Activity List Created, Voter Data - Note Added
  10DLC - Compliance Submission Blocked · Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Data - Activity List Created · Voter Data - Note Added
- **instrumented, never observed** — 36 event(s) · elevated: Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Contacts - Match Changed · Email - Send Completed · Issue Capture - Memo Auto Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Transcription Failed · Issue Capture - Memo Uploaded · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Polls - Poll Reply Favorited · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Priorities - Results Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (83)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=241 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=204 |  |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=129; week 3 vs base 121.5; last_seen 2026-11-25; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=6 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 3 anomaly drop, active (elevated) | Outreach - Campaign Completed | active | yes | 30d=295; week 6 vs base 178.2; last_seen 2026-11-25 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Viewed | active | yes | 30d=224; week 2 vs base 79.8; last_seen 2026-11-26 |  |
| 3 anomaly drop, active (elevated) | 10DLC - Schedule Banner Clicked | active | yes | 30d=71; week 1 vs base 36.0; last_seen 2026-11-20; PR https://github.com/thegoodparty/omni/pull/3093 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Campaign Approved | active | yes | 30d=58; week 1 vs base 89.8; last_seen 2026-11-25; PR https://github.com/thegoodparty/omni/pull/1642 |  |
| 3 anomaly drop, active (elevated) | Outreach - Door Knocking Door Logged | active | yes | 30d=3; week 3 vs base 214.8; last_seen 2026-11-20; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Voter Guide - Show More Clicked | code_unknown |  | 30d=2967; week 53 vs base 1181.5; last_seen 2026-11-28 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Contact Viewed | active |  | 30d=1609; week 65 vs base 3744.8; last_seen 2026-11-26; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=41; week 2 vs base 41.8; last_seen 2026-11-24 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call List Created | active |  | 30d=33; week 1 vs base 28.8; last_seen 2026-11-21 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=7; week 1 vs base 48.5; last_seen 2026-11-06; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 4 anomaly drop, active | Pro Upgrade - Verification Submitted Viewed | active |  | 30d=3; week 1 vs base 21.0; last_seen 2026-11-25 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=2; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner: Click Start | retired | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Texting Setup Banner Viewed | retired |  | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner Viewed | retired |  | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Banner: Click Get Pro | retired | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | 10DLC - Compliance Submission Blocked | dormant | yes | 30d=0; last_seen 2026-10-30; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Voter Data - Note Added | dormant | yes | 30d=0; week 1 vs base 39.0; last_seen 2026-10-29 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Contacts - Match Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Email - Send Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3330 |  |
| 7 instrumented, never observed | Issue Capture - Memo Auto Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Queued Offline | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Uploaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Polls - Poll Reply Favorited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3473 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2928 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Priorities - Results Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (50)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Settings - Delete Account: Cancel Delete · Account - Pro Subscription Confirmed · Polls - Poll Results Issue Details Viewed · Polls - Schedule Poll Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Outreach - Door Knocking Route Build Failed · Profile - Policy Priorities: Click Delete · Polls - Low Confidence Modal Clicked · Profile - Running Against: Click Add New · Polls - Schedule Poll Completed · Polls - Poll Preview Completed · Ordinances - Draft Details Status Updated · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Profile - Running Against: Submit Edit · Polls - Poll Created · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Constituent Data - List Boundary Saved · Polls - Poll Bias Detection Shown · Profile - Running Against: Submit Add New · Outreach - Door Knocking Not A Voter Reason Set · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · question_complete · Candidate Website - Purchased domain · Team - Member Removed · P2P Upgrade - Modal: Click Button · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Polls - Audience Selection Completed · Profile - Running Against: Click Save · P2P Upgrade - Modal: Exit · Voter Outreach - 10DLC Compliance PIN Resent · Profile - Policy Priorities: Submit Delete · Payment - Completed · Polls - Expand Poll Recommendations Completed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Voter Outreach - Recommended List Failed · Constituent Data - Note Added · Chief Of Staff - Citation Opened · Polls - Constituent Data Unavailable Viewed · Dashboard - Campaign Plan: Plan Shared · Profile - Policy Priorities: Cancel Delete · Issue Capture - Memo Skipped · Issue Capture - Synthesis Requested · Briefing Assistant - Attachment Clicked

**Too new to judge (5)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Contacts - Civic Panel Wave Errored · Contacts - Import Failed · Contacts - Import Undone · Outreach - SMS Message Updated

### Changes since last run

- new: 10DLC - Compliance Submission Blocked, Contacts - Match Changed, Email - Send Completed, Issue Capture - Memo Skipped, Issue Capture - Synthesis Requested, Outreach - Campaign Completed, Outreach - Phone Banking Call List Created, Polls - Poll Created, Polls - Poll Reply Favorited, Pro Upgrade - Verification Submitted Viewed, Profile - Policy Priorities: Cancel Delete, Profile - Policy Priorities: Click Delete, Profile - Policy Priorities: Submit Delete, Voter Data - Contact Viewed
- escalated: 10DLC - Schedule Banner Clicked, Pro Upgrade - Banner Viewed, Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner Viewed, Pro Upgrade - Texting Setup Banner: Click Start, Voter Data - Note Added
- resolved: Chief Of Staff - Attached Document Queried, Content Builder: Generation Completed, Content Builder: Generation Started, Navigation - Dashboard: Click Polls, Outreach - Phone Banking Call Logged, Person Profile - Completion Requested, Profile - Policy Priorities: Cancel Add, Profile - Policy Priorities: Click Edit, Voter Guide - Featured Candidate Clicked, Voter Outreach - 10DLC Compliance Completed, [Amplitude] Element Changed
- still open: 113 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 549/690 (80%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 117 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

43 new event(s) in watched families with no question; see the JSON report.

### Labels

41 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Contacts - Civic Panel Milestone Reached | product_label_conflict | win_contacts | 2026-11-12 |
| Contacts - Civic Panel Invite Review Dismissed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Review Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Submitted | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Completed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Briefings - Click Download | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Not Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Briefing Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Click Read Full Briefing | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Issue Detail Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
(26 more; see the JSON report.)

### Watchlist removals

15 watched event(s) retired in code. Remove each `events:` row in triage, or record a `kept:` row to keep watching it:

| event | retired |
|---|---|
| onboarding_complete | 2026-05-05 |
| Onboarding - Ballot Status Completed | 2026-07-13 |
| Onboarding - Candidate Affiliation Completed | 2026-07-13 |
| Onboarding - Candidate Pledge Completed | 2026-07-13 |
| Onboarding - Know Your Voters Completed | 2026-07-13 |
| Onboarding - Office Selection Completed | 2026-07-13 |
| Onboarding - Party Selection Completed | 2026-07-13 |
| Onboarding - Path To Victory Completed | 2026-07-13 |
| Onboarding - Pledge Completed | 2026-07-13 |
| Onboarding - Welcome Completed | 2026-07-13 |
| Pro Upgrade - Splash Page: Click upgrade | 2026-07-13 |
| Schedule Text Campaign: Submit | 2026-07-13 |
| Voter Outreach - Phone Banking Call Sheet Downloaded | 2026-09-29 |
| Onboarding - User Created | 2026-10-09 |
| Pro Upgrade - Texting Setup Banner: Click Start | 2026-10-21 |

## 2026-11-26

Basis: complete weeks before 2026-11-23. 770 events — active 347, retired 235, dormant 69, instrumented_never_observed 41, system 39, code_unknown 37, deprecating 2. 130 flagged (81 priority in 5 cause(s), 49 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | win_activated_users | 2026-11-09 | 300.5 /wk |
| Outreach - Door Knocking Door Logged[excluding product=serve] | win_activated_users | 2026-11-02 | 367.0 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |
| Outreach - Phone Banking Call Logged[excluding product=serve] | win_activated_users | 2026-11-09 | 840.5 /wk |
| Voter Outreach - Campaign Scheduled | win_activated_users | 2026-11-09 | 251.8 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 5 event(s) · elevated: Outreach - Campaign Completed[excluding method=manual, excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win], Outreach - Phone Banking Call Logged[excluding product=serve], Voter Outreach - Campaign Scheduled
  Outreach - Campaign Completed[excluding method=manual, excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win] · Outreach - Phone Banking Call Logged[excluding product=serve] · Voter Outreach - Campaign Scheduled
- **anomaly drop** — 17 event(s) · elevated: 10DLC - Schedule Banner Clicked, Outreach - Door Knocking Door Logged, Outreach - Phone Banking Call Logged, Voter Data - Note Added, Voter Outreach - 10DLC Compliance Completed, Voter Outreach - Campaign Approved
  10DLC - Schedule Banner Clicked · Chief Of Staff - Attached Document Queried · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Outreach - Phone Banking Call Sheet Downloaded · Outreach - Phone Banking Contact Viewed · Person Profile - Completion Requested · Pro Upgrade - SMS Cutoff Notice Viewed · Profile - Policy Priorities: Cancel Add · Profile - Policy Priorities: Click Edit · Voter Data - Note Added · Voter Guide - Featured Candidate Clicked · Voter Guide - Show More Clicked · Voter Outreach - 10DLC Compliance Completed · Voter Outreach - Campaign Approved · Voter Outreach - Free Texts Offer Redeemed · [Amplitude] Element Changed
- **intent divergence** — 6 event(s)
  AI Assistant - Response Completed · AI Assistant - Response Failed · Pro Upgrade - EIN: Hover help · Pro Upgrade - Value Prop Viewed · Pro Upgrade - Value Prop: Click Get Pro · Pro Upgrade - Value Prop: Click Maybe later
- **dormant, elevated** — 20 event(s) · elevated: Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Pro Upgrade - Banner: Click Get Pro, Pro Upgrade - Texting Setup Banner: Click Start, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Data - Activity List Created
  Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Pro Upgrade - Banner: Click Get Pro · Pro Upgrade - Texting Setup Banner: Click Start · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 33 event(s) · elevated: Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Auto Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Transcription Failed · Issue Capture - Memo Uploaded · Issue Capture - Theme Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Report Back Sent · Priorities - Results Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (81)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Voter Outreach - Campaign Scheduled | active | yes | 30d=432; last_seen 2026-11-23; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 0 OKR anchor dormant (latched) | Outreach - Campaign Completed[excluding method=manual, excluding product=serve] | okr_anchor_dormant | yes | 30d=201 |  |
| 0 OKR anchor dormant (latched) | Outreach - Phone Banking Call Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=195 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=3 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 3 anomaly drop, active (elevated) | Outreach - Phone Banking Call Logged | active | yes | 30d=761; week 12 vs base 840.5; last_seen 2026-11-21; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Campaign Approved | active | yes | 30d=288; week 1 vs base 139.0; last_seen 2026-11-20; PR https://github.com/thegoodparty/omni/pull/1642 |  |
| 3 anomaly drop, active (elevated) | Outreach - Door Knocking Door Logged | active | yes | 30d=93; week 1 vs base 367.5; last_seen 2026-11-20; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - 10DLC Compliance Completed | active | yes | 30d=10; week 1 vs base 21.2; last_seen 2026-11-19; PR https://github.com/thegoodparty/gp-api/pull/457 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Note Added | active | yes | 30d=1; week 1 vs base 39.0; last_seen 2026-10-29 |  |
| 4 anomaly drop, active | [Amplitude] Element Changed | system |  | 30d=13044; week 1222 vs base 62220.2; last_seen 2026-11-25 |  |
| 4 anomaly drop, active | Voter Guide - Show More Clicked | code_unknown |  | 30d=4280; week 55 vs base 1584.8; last_seen 2026-11-25 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Contact Viewed | active |  | 30d=3845; week 17 vs base 4381.0; last_seen 2026-11-21; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Voter Guide - Featured Candidate Clicked | code_unknown |  | 30d=433; week 5 vs base 194.2; last_seen 2026-11-24 |  |
| 4 anomaly drop, active | 10DLC - Schedule Banner Clicked | code_unknown | yes | 30d=130; week 1 vs base 55.5; last_seen 2026-11-20 |  |
| 4 anomaly drop, active | Outreach - Phone Banking Call Sheet Downloaded | active |  | 30d=73; week 1 vs base 65.8; last_seen 2026-11-24 |  |
| 4 anomaly drop, active | Profile - Policy Priorities: Click Edit | active |  | 30d=70; week 1 vs base 35.2; last_seen 2026-11-23; PR https://github.com/thegoodparty/gp-webapp/pull/1769 |  |
| 4 anomaly drop, active | Chief Of Staff - Attached Document Queried | active |  | 30d=65; week 1 vs base 23.5; last_seen 2026-11-23; PR https://github.com/thegoodparty/omni/pull/2100 |  |
| 4 anomaly drop, active | Profile - Policy Priorities: Cancel Add | active |  | 30d=60; week 1 vs base 25.0; last_seen 2026-11-23; PR https://github.com/thegoodparty/gp-webapp/pull/1769 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=30; week 1 vs base 48.5; last_seen 2026-11-06; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=29; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 4 anomaly drop, active | Person Profile - Completion Requested | active |  | 30d=2; week 2 vs base 73.5; last_seen 2026-11-07; PR https://github.com/thegoodparty/omni/pull/1671 |  |
| 5 intent divergence | Pro Upgrade - Value Prop Viewed | retired |  | 30d=0; week 1 vs base 27.0; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Get Pro | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Value Prop: Click Maybe later | retired |  | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - EIN: Hover help | retired |  | 30d=0; last_seen 2026-10-11; PR https://github.com/thegoodparty/gp-webapp/pull/1987 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Pro Upgrade - Banner: Click Get Pro | dormant | yes | 30d=0; last_seen 2026-10-21; PR https://github.com/thegoodparty/gp-webapp/pull/2001 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Pro Upgrade - Texting Setup Banner: Click Start | dormant | yes | 30d=0; last_seen 2026-10-20; PR https://github.com/thegoodparty/omni/pull/1114 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Issue Capture - Memo Auto Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Queued Offline | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Memo Transcription Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Issue Capture - Memo Uploaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Theme Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3232 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Report Back Sent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Priorities - Results Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (49)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Polls - Schedule Poll Viewed · Account - Pro Subscription Confirmed · Settings - Delete Account: Cancel Delete · Polls - Poll Results Issue Details Viewed · P2P Upgrade - Modal: Modal Shown · Polls - Poll Question Viewed · Polls - Low Confidence Modal Clicked · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Polls - Schedule Poll Completed · Polls - Poll Preview Completed · Profile - Running Against: Click Add New · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Polls - Poll Bias Detection Shown · Profile - Running Against: Submit Add New · Polls - Poll Preview Viewed · Payment - Schedule and Pay Viewed · Polls - Expand Poll Review Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · P2P Upgrade - Modal: Click Button · Pro Upgrade - Banner Viewed · Polls - Add Image Viewed · Profile - Running Against: Click Edit · Polls - Audience Selection Completed · Navigation - Dashboard: Click Polls · Profile - Running Against: Click Save · P2P Upgrade - Modal: Exit · Content Builder: Generation Started · Pro Upgrade - Texting Setup Banner Viewed · Payment - Completed · Ordinances - Draft Details Status Updated · Voter Outreach - 10DLC Compliance PIN Resent · Briefing Assistant - Attachment Clicked · Chief Of Staff - Citation Opened · Polls - Constituent Data Unavailable Viewed · Dashboard - Campaign Plan: Plan Shared · Voter Outreach - Recommended List Failed · Team - Member Removed · Constituent Data - List Boundary Saved · Outreach - Door Knocking Not A Voter Reason Set · Outreach - Door Knocking Route Build Failed · Constituent Data - Note Added

**Too new to judge (8)**: instrumented in the last 30 days and not fired yet, so not flagged: Account - Paid Plan Updated · Contacts - Civic Panel Wave Errored · Contacts - Import Failed · Contacts - Import Undone · Contacts - Match Changed · Email - Send Completed · Outreach - SMS Message Updated · Polls - Poll Reply Favorited

### Changes since last run

- new: 21 (see flagged table)
- escalated: Pro Upgrade - EIN: Hover help, Pro Upgrade - Value Prop Viewed, Pro Upgrade - Value Prop: Click Get Pro, Pro Upgrade - Value Prop: Click Maybe later
- resolved: 33 (see flagged table)
- still open: 105 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 549/690 (80%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 117 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

44 new event(s) in watched families with no question; see the JSON report.

### Labels

41 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Contacts - Civic Panel Milestone Reached | product_label_conflict | win_contacts | 2026-11-12 |
| Contacts - Civic Panel Invite Review Dismissed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Review Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Submitted | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Completed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Briefings - Click Download | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Not Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Briefing Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Click Read Full Briefing | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Issue Detail Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
(26 more; see the JSON report.)

### Watchlist removals

14 watched event(s) retired in code. Remove each `events:` row in triage, or record a `kept:` row to keep watching it:

| event | retired |
|---|---|
| onboarding_complete | 2026-05-05 |
| Onboarding - Ballot Status Completed | 2026-07-13 |
| Onboarding - Candidate Affiliation Completed | 2026-07-13 |
| Onboarding - Candidate Pledge Completed | 2026-07-13 |
| Onboarding - Know Your Voters Completed | 2026-07-13 |
| Onboarding - Office Selection Completed | 2026-07-13 |
| Onboarding - Party Selection Completed | 2026-07-13 |
| Onboarding - Path To Victory Completed | 2026-07-13 |
| Onboarding - Pledge Completed | 2026-07-13 |
| Onboarding - Welcome Completed | 2026-07-13 |
| Pro Upgrade - Splash Page: Click upgrade | 2026-07-13 |
| Schedule Text Campaign: Submit | 2026-07-13 |
| Voter Outreach - Phone Banking Call Sheet Downloaded | 2026-09-29 |
| Onboarding - User Created | 2026-10-09 |

## 2026-11-19

Basis: complete weeks before 2026-11-16. 768 events — active 348, retired 229, dormant 67, instrumented_never_observed 45, system 39, code_unknown 37, deprecating 3. 142 flagged (94 priority in 5 cause(s), 48 dormant tail).

### OKR anchors dormant (latched)

| instrument | metric | broken since | pre-break level |
| --- | --- | --- | --- |
| Outreach - Door Knocking Door Logged[excluding product=serve] | win_activated_users | 2026-11-02 | 367.0 /wk |
| Outreach - Door Knocking Door Logged[excluding product=win] | activated_serve_users | 2026-10-26 | 0.5 /wk |

Clears on recovery, or when the metric's `anchored_on` changes in the semantic layer. There is no dismiss path.

### Flagged (by cause)

- **OKR anchor dormant** — 2 event(s) · elevated: Outreach - Door Knocking Door Logged[excluding product=serve], Outreach - Door Knocking Door Logged[excluding product=win]
  Outreach - Door Knocking Door Logged[excluding product=serve] · Outreach - Door Knocking Door Logged[excluding product=win]
- **anomaly drop** — 42 event(s) · elevated: 10 DLC Compliance - PIN Verification Completed, Outreach - Campaign Completed, Outreach - Door Knocking Door Logged, Voter Data - Contact Searched, Voter Data - Contact Viewed, Voter Data - List Exported, Voter Data - Note Added, Voter Data - Send Outreach Clicked, Voter Outreach - 10DLC Compliance Completed, Voter Outreach - Campaign Approved, Voter Outreach - Campaign Scheduled, Voter Outreach - Recommended List Accepted
  10 DLC Compliance - PIN Verification Completed · Chief Of Staff - Attached Document Queried · Contacts - Download · Contacts - List Wizard Boundary Completed · Contacts - List Wizard Boundary Viewed · Contacts - List Wizard Conditions Completed · Contacts - List Wizard Conditions Viewed · Contacts - List Wizard Method Completed · Contacts - List Wizard Method Viewed · Contacts - List Wizard Name Completed · Contacts - List Wizard Name Viewed · Contacts - Segment Viewed · Door Knocking - Canvassing Totals Updated · Outreach - Campaign Completed · Outreach - Campaign Created · Outreach - Door Knocking Door Logged · Outreach - Door Knocking List Created · Outreach - Door Knocking Session Abandoned · Outreach - Door Knocking Session Started · Outreach - Draft Resumed · Person Profile - Completion Requested · Pro Upgrade - SMS Cutoff Notice Viewed · Pro Upgrade - Value Prop Viewed · Team - Outreach Assigned · Voter Data - Contact Searched · Voter Data - Contact Viewed · Voter Data - List Exported · Voter Data - Note Added · Voter Data - Send Outreach Clicked · Voter Guide - Featured Candidate Clicked · Voter Guide - Position Person Clicked · Voter Outreach - 10DLC Compliance Completed · Voter Outreach - 10DLC Compliance PIN Submitted · Voter Outreach - Campaign Approved · Voter Outreach - Campaign Scheduled · Voter Outreach - Free Texts Offer Redeemed · Voter Outreach - Recommended List Accepted · Win - Opponent Profile Viewed · Win - Opponent Standout Actions Viewed · [Amplitude] Element Changed · [Amplitude] Element Clicked · [Amplitude] Viewport Content Updated
- **intent divergence** — 2 event(s)
  AI Assistant - Response Completed · AI Assistant - Response Failed
- **dormant, elevated** — 19 event(s) · elevated: Poll - Results Synthesis Complete, Polls - Create Poll Clicked, Polls - Poll Question Completed, Polls - Poll Results Overview Viewed, Pro Upgrade - Value Prop: Click Get Pro, Serve Onboarding - Add Image Viewed, Serve Onboarding - Constituency Profile Viewed, Serve Onboarding - Getting Started Viewed, Serve Onboarding - Meet Your Constituents Viewed, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - Poll Preview Viewed, Serve Onboarding - Poll Strategy Viewed, Serve Onboarding - Poll Value Props Viewed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Serve Onboarding - Sworn In Completed, Serve Onboarding - Sworn In Viewed, Voter Data - Activity List Created
  Poll - Results Synthesis Complete · Polls - Create Poll Clicked · Polls - Poll Question Completed · Polls - Poll Results Overview Viewed · Pro Upgrade - Value Prop: Click Get Pro · Serve Onboarding - Add Image Viewed · Serve Onboarding - Constituency Profile Viewed · Serve Onboarding - Getting Started Viewed · Serve Onboarding - Meet Your Constituents Viewed · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - Poll Preview Viewed · Serve Onboarding - Poll Strategy Viewed · Serve Onboarding - Poll Value Props Viewed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Serve Onboarding - Sworn In Completed · Serve Onboarding - Sworn In Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 29 event(s) · elevated: Serve Onboarding - Priorities Errored
  Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Queued Offline · Issue Capture - Memo Uploaded · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Results Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Serve Onboarding - Priorities Errored · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (94)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=serve] | okr_anchor_dormant | yes | 30d=92 |  |
| 0 OKR anchor dormant (latched) | Outreach - Door Knocking Door Logged[excluding product=win] | okr_anchor_dormant | yes | 30d=0 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Searched | active | yes | 30d=975; week 6 vs base 411.2; last_seen 2026-11-15 |  |
| 3 anomaly drop, active (elevated) | Outreach - Campaign Completed | active | yes | 30d=962; week 15 vs base 343.0; last_seen 2026-11-16 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Campaign Scheduled | active | yes | 30d=682; week 8 vs base 251.8; last_seen 2026-11-16; PR https://github.com/thegoodparty/omni/pull/2124 |  |
| 3 anomaly drop, active (elevated) | Outreach - Door Knocking Door Logged | active | yes | 30d=681; week 2 vs base 511.2; last_seen 2026-11-03; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Viewed | active | yes | 30d=600; week 2 vs base 210.0; last_seen 2026-11-16 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Campaign Approved | active | yes | 30d=492; week 1 vs base 197.5; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/1642 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - Recommended List Accepted | active | yes | 30d=435; week 3 vs base 162.8; last_seen 2026-11-10 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Send Outreach Clicked | active | yes | 30d=369; week 7 vs base 142.8; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 3 anomaly drop, active (elevated) | Voter Data - List Exported | active | yes | 30d=222; week 1 vs base 82.8; last_seen 2026-11-09; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Note Added | active | yes | 30d=144; week 1 vs base 39.0; last_seen 2026-10-29 |  |
| 3 anomaly drop, active (elevated) | Voter Outreach - 10DLC Compliance Completed | active | yes | 30d=30; week 1 vs base 31.5; last_seen 2026-11-03; PR https://github.com/thegoodparty/gp-api/pull/457 |  |
| 3 anomaly drop, active (elevated) | 10 DLC Compliance - PIN Verification Completed | active | yes | 30d=18; week 1 vs base 29.8; last_seen 2026-11-02; PR https://github.com/thegoodparty/gp-webapp/pull/1049 |  |
| 4 anomaly drop, active | [Amplitude] Element Clicked | system |  | 30d=894728; week 16707 vs base 371261.0; last_seen 2026-11-16 |  |
| 4 anomaly drop, active | [Amplitude] Viewport Content Updated | system |  | 30d=561850; week 9783 vs base 220061.8; last_seen 2027-01-25 |  |
| 4 anomaly drop, active | [Amplitude] Element Changed | system |  | 30d=211503; week 2136 vs base 96787.2; last_seen 2026-11-16 |  |
| 4 anomaly drop, active | Voter Guide - Position Person Clicked | code_unknown |  | 30d=32393; week 354 vs base 9758.8; last_seen 2026-11-16 |  |
| 4 anomaly drop, active | Outreach - Campaign Created | active |  | 30d=1326; week 11 vs base 571.5; last_seen 2026-11-16; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Voter Guide - Featured Candidate Clicked | code_unknown |  | 30d=772; week 9 vs base 199.8; last_seen 2026-11-16 |  |
| 4 anomaly drop, active | Contacts - Segment Viewed | active |  | 30d=572; week 8 vs base 217.0; last_seen 2026-11-12; PR https://github.com/thegoodparty/gp-webapp/pull/958 |  |
| 4 anomaly drop, active | Contacts - List Wizard Method Viewed | active |  | 30d=541; week 1 vs base 202.0; last_seen 2026-11-09; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Contacts - List Wizard Conditions Viewed | active |  | 30d=446; week 3 vs base 162.2; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Contacts - List Wizard Method Completed | active |  | 30d=412; week 1 vs base 149.8; last_seen 2026-11-09; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Outreach - Door Knocking Session Started | active |  | 30d=345; week 2 vs base 168.0; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Contacts - Download | active |  | 30d=256; week 2 vs base 94.5; last_seen 2026-11-12; PR https://github.com/thegoodparty/gp-webapp/pull/958 |  |
| 4 anomaly drop, active | Contacts - List Wizard Boundary Viewed | active |  | 30d=246; week 3 vs base 91.0; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/1971 |  |
| 4 anomaly drop, active | Door Knocking - Canvassing Totals Updated | active |  | 30d=244; week 1 vs base 142.2; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/1698 |  |
| 4 anomaly drop, active | Contacts - List Wizard Conditions Completed | active |  | 30d=240; week 3 vs base 88.2; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Contacts - List Wizard Name Viewed | active |  | 30d=214; week 2 vs base 78.5; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Contacts - List Wizard Boundary Completed | active |  | 30d=214; week 2 vs base 78.5; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/1971 |  |
| 4 anomaly drop, active | Win - Opponent Profile Viewed | active |  | 30d=212; week 4 vs base 100.8; last_seen 2026-11-15 |  |
| 4 anomaly drop, active | Contacts - List Wizard Name Completed | active |  | 30d=199; week 2 vs base 71.5; last_seen 2026-11-12; PR https://github.com/thegoodparty/omni/pull/959 |  |
| 4 anomaly drop, active | Outreach - Door Knocking List Created | active |  | 30d=156; week 1 vs base 112.5; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Outreach - Door Knocking Session Abandoned | active |  | 30d=144; week 2 vs base 56.8; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 4 anomaly drop, active | Team - Outreach Assigned | active |  | 30d=142; week 1 vs base 59.0; last_seen 2026-11-11 |  |
| 4 anomaly drop, active | Chief Of Staff - Attached Document Queried | active |  | 30d=94; week 1 vs base 39.2; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/2100 |  |
| 4 anomaly drop, active | Win - Opponent Standout Actions Viewed | active |  | 30d=89; week 1 vs base 39.0; last_seen 2026-11-11; PR https://github.com/thegoodparty/omni/pull/663 |  |
| 4 anomaly drop, active | Voter Outreach - Free Texts Offer Redeemed | active |  | 30d=80; week 1 vs base 48.5; last_seen 2026-11-06; PR https://github.com/thegoodparty/gp-api/pull/520 |  |
| 4 anomaly drop, active | Pro Upgrade - SMS Cutoff Notice Viewed | active |  | 30d=75; week 1 vs base 32.0; last_seen 2026-11-10; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 4 anomaly drop, active | Outreach - Draft Resumed | active |  | 30d=45; week 1 vs base 29.2; last_seen 2026-11-12 |  |
| 4 anomaly drop, active | Voter Outreach - 10DLC Compliance PIN Submitted | active |  | 30d=18; week 1 vs base 29.8; last_seen 2026-11-02; PR https://github.com/thegoodparty/gp-webapp/pull/894 |  |
| 4 anomaly drop, active | Person Profile - Completion Requested | active |  | 30d=2; week 2 vs base 76.8; last_seen 2026-11-07; PR https://github.com/thegoodparty/omni/pull/1671 |  |
| 4 anomaly drop, active | Pro Upgrade - Value Prop Viewed | active |  | 30d=1; week 1 vs base 32.5; last_seen 2026-10-23; PR https://github.com/thegoodparty/gp-webapp/pull/1983 |  |
| 5 intent divergence | AI Assistant - Response Completed | deprecating |  | 30d=0; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 5 intent divergence | AI Assistant - Response Failed | deprecating |  | 30d=0; last_seen 2026-07-27; PR https://github.com/thegoodparty/omni/pull/171 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Polls - Poll Question Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Strategy Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Pro Upgrade - Value Prop: Click Get Pro | dormant | yes | 30d=0; last_seen 2026-10-17; PR https://github.com/thegoodparty/gp-webapp/pull/1983 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Meet Your Constituents Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Completed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1103 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Sworn In Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Constituency Profile Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Getting Started Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Value Props Viewed | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Create Poll Clicked | dormant | yes | 30d=0; last_seen 2026-09-29; PR https://github.com/thegoodparty/gp-webapp/pull/1230 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Polls - Poll Results Overview Viewed | dormant | yes | 30d=0; last_seen 2026-10-07; PR https://github.com/thegoodparty/gp-webapp/pull/1135 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Captured | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Confirmed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Constituent Feedback - Issue Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2145 |  |
| 7 instrumented, never observed | Issue Capture - Memo Queued Offline | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Issue Capture - Memo Uploaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2490 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Outreach - SMS Cutoff Notice Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2747 |  |
| 7 instrumented, never observed | Polls - Gather More Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2808 |  |
| 7 instrumented, never observed | Priorities - Get Answers Clicked | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Priorities - Plan Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2538 |  |
| 7 instrumented, never observed | Priorities - Results Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Errored | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/3249 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (48)** — code present, 0 fires/30d, not elevated: Polls - Audience Selection Viewed · Polls - Add Image Completed · Account - Pro Subscription Confirmed · Polls - Schedule Poll Viewed · Polls - Poll Results Issue Details Viewed · P2P Upgrade - Modal: Modal Shown · Pro Upgrade - EIN: Hover help · Polls - Poll Question Viewed · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Polls - Poll Preview Completed · Polls - Schedule Poll Completed · Pro Upgrade - Committee Check Page: Hover "EIN number" help · Profile - Running Against: Submit Edit · Pro Upgrade - Candidate Profile Viewed · Polls - Expand Poll Recommendations Viewed · Candidate Website - Continued · Polls - Poll Bias Detection Shown · Profile - Running Against: Submit Add New · Dashboard - Path to Victory: Exit Understand Path to Victory · Payment - Schedule and Pay Viewed · Polls - Poll Preview Viewed · question_complete · Candidate Website - Purchased domain · P2P Upgrade - Modal: Click Button · Profile - Running Against: Click Edit · Polls - Add Image Viewed · Pro Upgrade - Value Prop: Click Maybe later · Polls - Audience Selection Completed · Profile - Running Against: Click Save · P2P Upgrade - Modal: Exit · Content Builder: Generation Started · Polls - Low Confidence Modal Clicked · Chief Of Staff - Citation Opened · Payment - Completed · Polls - Poll Question Optimized · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Voter Outreach - Recommended List Failed · Constituent Data - List Boundary Saved · Ordinances - Draft Details Status Updated · Constituent Data - Note Added · Outreach - Door Knocking Route Build Failed · Dashboard - Campaign Plan: Plan Shared · Polls - Constituent Data Unavailable Viewed · Briefing Assistant - Attachment Clicked · Team - Member Removed

**Too new to judge (16)**: instrumented in the last 30 days and not fired yet, so not flagged: Contacts - Ambiguous Row Resolved · Contacts - Civic Panel Ready · Contacts - Import Completed · Contacts - Import Consent Affirmed · Contacts - Import Failed · Contacts - Import Started · Contacts - Import Undone · Contacts - Match Changed · Email - Send Completed · Issue Capture - Memo Auto Confirmed · Issue Capture - Memo Transcription Failed · Issue Capture - Theme Viewed · Outreach - SMS Message Updated · Outreach - SMS Test Completed · Polls - Poll Reply Favorited · Priorities - Report Back Sent

### Changes since last run

- new: 112 (see flagged table)
- escalated: AI Assistant - Response Completed, AI Assistant - Response Failed
- resolved: Briefing Assistant - Agenda Submission Failed, Campaign - Follow-On Blocked, Community Issues - Ask AI Started, Community Issues - Dispatch Skipped, Constituent Data - Activity List Created, Serve Onboarding - Build And Grow Your List Completed, Serve Onboarding - Build And Grow Your List Viewed, Serve Onboarding - Hear From The Loudest Voices Completed, Serve Onboarding - Hear From The Loudest Voices Viewed, Serve Onboarding - Priorities Completed, Serve Onboarding - Priorities Viewed, Serve Onboarding - Where Your Community Stands Completed, Serve Onboarding - Where Your Community Stands Viewed, Serve Onboarding - You Represent Completed, Serve Onboarding - You Represent Viewed
- still open: 28 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 548/684 (80%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · 10DLC - Schedule Banner Clicked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Serve Onboarding - Office Status Completed · Serve Onboarding - Party Designation Completed · Serve Onboarding - Term Dates Completed · Serve Onboarding - Welcome Completed · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 112 (not listed).

### Watchlist proposals (OKR legs)

No OKR leg to add.

44 new event(s) in watched families with no question; see the JSON report.

### Labels

42 event(s) with a missing or conflicting product label. Label each in Amplitude with the `event-metadata` skill, or add it to `dismissed:` in `monitored_events.yaml`:

| event | finding | family | first seen |
|---|---|---|---|
| Contacts - Civic Panel Milestone Reached | product_label_conflict | win_contacts | 2026-11-12 |
| Contacts - Civic Panel Invite Review Dismissed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Review Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Submitted | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Viewed | product_label_conflict | win_contacts | 2026-10-28 |
| Contacts - Civic Panel Invite Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Completed | product_label_conflict | win_contacts | 2026-10-26 |
| Contacts - Civic Panel Managed Invite Value Prop Viewed | product_label_conflict | win_contacts | 2026-10-26 |
| Briefings - Click Download | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Feedback: Not Helpful | product_label_conflict | win_briefings | 2026-04-13 |
| Briefings - Briefing Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Click Read Full Briefing | product_label_conflict | win_briefings | 2026-04-10 |
| Briefings - Issue Detail Viewed | product_label_conflict | win_briefings | 2026-04-10 |
| Issue Capture - Synthesis Completed | no_product_label | other | 2026-11-12 |
(27 more; see the JSON report.)

### Watchlist removals

14 watched event(s) retired in code. Remove each `events:` row in triage, or record a `kept:` row to keep watching it:

| event | retired |
|---|---|
| onboarding_complete | 2026-05-05 |
| Onboarding - Ballot Status Completed | 2026-07-13 |
| Onboarding - Candidate Affiliation Completed | 2026-07-13 |
| Onboarding - Candidate Pledge Completed | 2026-07-13 |
| Onboarding - Know Your Voters Completed | 2026-07-13 |
| Onboarding - Office Selection Completed | 2026-07-13 |
| Onboarding - Party Selection Completed | 2026-07-13 |
| Onboarding - Path To Victory Completed | 2026-07-13 |
| Onboarding - Pledge Completed | 2026-07-13 |
| Onboarding - Welcome Completed | 2026-07-13 |
| Pro Upgrade - Splash Page: Click upgrade | 2026-07-13 |
| Schedule Text Campaign: Submit | 2026-07-13 |
| Voter Outreach - Phone Banking Call Sheet Downloaded | 2026-09-29 |
| Onboarding - User Created | 2026-10-09 |

## 2026-10-22

Basis: complete weeks before 2026-10-19. 735 events — active 345, retired 150, deprecating 79, instrumented_never_observed 59, system 39, code_unknown 34, dormant 29. 45 flagged (22 priority in 2 cause(s), 23 dormant tail).

### Flagged (by cause)

- **dormant, elevated** — 6 event(s) · elevated: Community Issues - Ask AI Started, Poll - Results Synthesis Complete, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Poll - Results Synthesis Complete · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 16 event(s) · elevated: Serve Onboarding - Build And Grow Your List Completed, Serve Onboarding - Build And Grow Your List Viewed, Serve Onboarding - Hear From The Loudest Voices Completed, Serve Onboarding - Hear From The Loudest Voices Viewed, Serve Onboarding - Priorities Completed, Serve Onboarding - Priorities Viewed, Serve Onboarding - Where Your Community Stands Completed, Serve Onboarding - Where Your Community Stands Viewed, Serve Onboarding - You Represent Completed, Serve Onboarding - You Represent Viewed
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Constituent Data - Follow Up List Created · Ordinances - Draft Details Deleted · Serve Onboarding - Build And Grow Your List Completed · Serve Onboarding - Build And Grow Your List Viewed · Serve Onboarding - Hear From The Loudest Voices Completed · Serve Onboarding - Hear From The Loudest Voices Viewed · Serve Onboarding - Priorities Completed · Serve Onboarding - Priorities Viewed · Serve Onboarding - Where Your Community Stands Completed · Serve Onboarding - Where Your Community Stands Viewed · Serve Onboarding - You Represent Completed · Serve Onboarding - You Represent Viewed · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (22)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (23)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Payment - Completed · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Running Against: Click Save · Content Builder: Generation Started · AI Assistant - Response Completed · Dashboard - Campaign Plan: Plan Shared · Ordinances - Draft Details Status Updated · Campaign - Follow-On Blocked · AI Assistant - Response Failed · Briefing Assistant - Agenda Submission Failed · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

**Too new to judge (43)**: instrumented in the last 30 days and not fired yet, so not flagged: Civic Panel - Goal Reached · Civic Panel - Membership Changed · Civic Panel - Panel Viewed · Civic Panel - Plan Created · Civic Panel - Plan Updated · Civic Panel - Step Completed · Civic Panel - Step Opened · Civic Panel - Step Skipped · Civic Panel - Step Started · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Recorded · Issue Capture - Memo Skipped · Issue Capture - Memo Uploaded · Issue Capture - Report Viewed · Issue Capture - Synthesis Completed · Issue Capture - Synthesis Requested · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Check State Changed · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Results Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed

### Changes since last run

- new: none
- escalated: none
- resolved: 17 (see flagged table)
- still open: 45 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 518/637 (81%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 100 (not listed).

20 new event(s) in watched families with no question; see the JSON report.

### Watchlist removals

14 watched event(s) retired in code. Remove each `events:` row in triage, or record a `kept:` row to keep watching it:

| event | retired |
|---|---|
| onboarding_complete | 2026-05-05 |
| Onboarding - Ballot Status Completed | 2026-07-13 |
| Onboarding - Candidate Affiliation Completed | 2026-07-13 |
| Onboarding - Candidate Pledge Completed | 2026-07-13 |
| Onboarding - Know Your Voters Completed | 2026-07-13 |
| Onboarding - Office Selection Completed | 2026-07-13 |
| Onboarding - Party Selection Completed | 2026-07-13 |
| Onboarding - Path To Victory Completed | 2026-07-13 |
| Onboarding - Pledge Completed | 2026-07-13 |
| Onboarding - Welcome Completed | 2026-07-13 |
| Pro Upgrade - Splash Page: Click upgrade | 2026-07-13 |
| Schedule Text Campaign: Submit | 2026-07-13 |
| Voter Outreach - Phone Banking Call Sheet Downloaded | 2026-09-29 |
| Onboarding - User Created | 2026-10-09 |

## 2026-10-19

Basis: complete weeks before 2026-10-19. 737 events — active 330, retired 148, deprecating 81, instrumented_never_observed 64, dormant 42, system 39, code_unknown 33. 62 flagged (28 priority in 3 cause(s), 34 dormant tail).

### Flagged (by cause)

- **intent divergence** — 4 event(s) · elevated: Serve Onboarding - Know Your Constituents Completed, Serve Onboarding - Know Your Constituents Viewed
  Contacts - Assistant Message Sent · Priorities - Message Sent · Serve Onboarding - Know Your Constituents Completed · Serve Onboarding - Know Your Constituents Viewed
- **dormant, elevated** — 8 event(s) · elevated: Community Issues - Ask AI Started, Poll - Results Synthesis Complete, Pro Upgrade - Texting Setup Banner: Click Start, Serve Onboarding - BR Suggestion Changed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Poll - Results Synthesis Complete · Pro Upgrade - Texting Setup Banner: Click Start · Serve Onboarding - BR Suggestion Changed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 16 event(s) · elevated: Serve Onboarding - Build And Grow Your List Completed, Serve Onboarding - Build And Grow Your List Viewed, Serve Onboarding - Hear From The Loudest Voices Completed, Serve Onboarding - Hear From The Loudest Voices Viewed, Serve Onboarding - Priorities Completed, Serve Onboarding - Priorities Viewed, Serve Onboarding - Where Your Community Stands Completed, Serve Onboarding - Where Your Community Stands Viewed, Serve Onboarding - You Represent Completed, Serve Onboarding - You Represent Viewed
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Constituent Data - Follow Up List Created · Ordinances - Draft Details Deleted · Serve Onboarding - Build And Grow Your List Completed · Serve Onboarding - Build And Grow Your List Viewed · Serve Onboarding - Hear From The Loudest Voices Completed · Serve Onboarding - Hear From The Loudest Voices Viewed · Serve Onboarding - Priorities Completed · Serve Onboarding - Priorities Viewed · Serve Onboarding - Where Your Community Stands Completed · Serve Onboarding - Where Your Community Stands Viewed · Serve Onboarding - You Represent Completed · Serve Onboarding - You Represent Viewed · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (28)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 5 intent divergence | Contacts - Assistant Message Sent | deprecating |  | 30d=123; last_seen 2026-10-18; PR https://github.com/thegoodparty/omni/pull/959 | declared in-use but code removed + quiet |
| 5 intent divergence | Priorities - Message Sent | deprecating |  | 30d=48; last_seen 2026-10-16; PR https://github.com/thegoodparty/omni/pull/2538 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Completed | deprecating | yes | 30d=10; last_seen 2026-10-16; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Viewed | deprecating | yes | 30d=10; last_seen 2026-10-16; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Pro Upgrade - Texting Setup Banner: Click Start | dormant | yes | 30d=0; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/1114 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - BR Suggestion Changed | dormant | yes | 30d=0; last_seen 2026-09-17; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (34)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Pro Upgrade - Texting Setup Banner Viewed · Payment - Completed · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Running Against: Click Save · Content Builder: Generation Started · AI Assistant - Response Completed · Ordinances - Current Law Viewed · Ordinances - Authority Completed · AI Assistant - Response Failed · Ordinances - Clarify Completed · Ordinances - Draft Creation Viewed · Ordinances - Current Law Completed · Dashboard - Campaign Plan: Plan Shared · Ordinances - Authority Viewed · Ordinances - How Others Solved It Viewed · Briefing Assistant - Agenda Submission Failed · Campaign - Follow-On Blocked · Ordinances - How Others Solved It Completed · Ordinances - Draft Creation Completed · Ordinances - Draft Details Status Updated · Ordinances - Draft Details Downloaded · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

**Too new to judge (48)**: instrumented in the last 30 days and not fired yet, so not flagged: AI Chat - Message Sent · Civic Panel - Goal Reached · Civic Panel - Membership Changed · Civic Panel - Panel Viewed · Civic Panel - Plan Created · Civic Panel - Plan Updated · Civic Panel - Step Completed · Civic Panel - Step Opened · Civic Panel - Step Skipped · Civic Panel - Step Started · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Recorded · Issue Capture - Memo Skipped · Issue Capture - Memo Uploaded · Issue Capture - Pending Memo Confirmed · Issue Capture - Report Viewed · Issue Capture - Synthesis Completed · Issue Capture - Synthesis Requested · Issue Capture - Tag Accepted · Issue Capture - Tag Dismissed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Check State Changed · Priorities - Get Answers Clicked · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Results Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed

### Changes since last run

- new: Contacts - Assistant Message Sent, Priorities - Message Sent
- escalated: none
- resolved: none
- still open: 60 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 515/634 (81%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 100 (not listed).

### Watchlist proposals (self-healing)

20 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Robocall - Canceled", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - SMS Cutoff Notice Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - SMS Cutoff Notice Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Polls - Poll Created", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Robocall - Reminder", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - List Boundary Saved", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - EIN: Click email me these steps", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
```
(5 more — see the JSON report.)

## 2026-10-19

Basis: complete weeks before 2026-10-19. 737 events — active 332, retired 148, deprecating 79, instrumented_never_observed 64, dormant 42, system 39, code_unknown 33. 60 flagged (26 priority in 3 cause(s), 34 dormant tail).

### Flagged (by cause)

- **intent divergence** — 2 event(s) · elevated: Serve Onboarding - Know Your Constituents Completed, Serve Onboarding - Know Your Constituents Viewed
  Serve Onboarding - Know Your Constituents Completed · Serve Onboarding - Know Your Constituents Viewed
- **dormant, elevated** — 8 event(s) · elevated: Community Issues - Ask AI Started, Poll - Results Synthesis Complete, Pro Upgrade - Texting Setup Banner: Click Start, Serve Onboarding - BR Suggestion Changed, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Poll - Results Synthesis Complete · Pro Upgrade - Texting Setup Banner: Click Start · Serve Onboarding - BR Suggestion Changed · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 16 event(s) · elevated: Serve Onboarding - Build And Grow Your List Completed, Serve Onboarding - Build And Grow Your List Viewed, Serve Onboarding - Hear From The Loudest Voices Completed, Serve Onboarding - Hear From The Loudest Voices Viewed, Serve Onboarding - Priorities Completed, Serve Onboarding - Priorities Viewed, Serve Onboarding - Where Your Community Stands Completed, Serve Onboarding - Where Your Community Stands Viewed, Serve Onboarding - You Represent Completed, Serve Onboarding - You Represent Viewed
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Constituent Data - Follow Up List Created · Ordinances - Draft Details Deleted · Serve Onboarding - Build And Grow Your List Completed · Serve Onboarding - Build And Grow Your List Viewed · Serve Onboarding - Hear From The Loudest Voices Completed · Serve Onboarding - Hear From The Loudest Voices Viewed · Serve Onboarding - Priorities Completed · Serve Onboarding - Priorities Viewed · Serve Onboarding - Where Your Community Stands Completed · Serve Onboarding - Where Your Community Stands Viewed · Serve Onboarding - You Represent Completed · Serve Onboarding - You Represent Viewed · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (26)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Completed | deprecating | yes | 30d=10; last_seen 2026-10-16; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Viewed | deprecating | yes | 30d=10; last_seen 2026-10-16; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Pro Upgrade - Texting Setup Banner: Click Start | dormant | yes | 30d=0; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/1114 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - BR Suggestion Changed | dormant | yes | 30d=0; last_seen 2026-09-17; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Build And Grow Your List Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Hear From The Loudest Voices Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Priorities Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - Where Your Community Stands Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Completed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Serve Onboarding - You Represent Viewed | instrumented_never_observed | yes | 30d=0; PR https://github.com/thegoodparty/omni/pull/2921 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (34)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Pro Upgrade - Texting Setup Banner Viewed · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · AI Assistant - Response Completed · Ordinances - Current Law Viewed · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Ordinances - Authority Completed · AI Assistant - Response Failed · Profile - Running Against: Submit Add New · question_complete · Candidate Website - Purchased domain · Ordinances - Draft Creation Viewed · Profile - Running Against: Click Edit · Profile - Running Against: Click Save · Content Builder: Generation Started · Payment - Completed · Ordinances - Authority Viewed · Ordinances - Draft Creation Completed · Polls - Expand Poll Review Viewed · Ordinances - How Others Solved It Viewed · Payment - Review and Pay Screen Viewed · Ordinances - Clarify Completed · Ordinances - Current Law Completed · Ordinances - How Others Solved It Completed · Ordinances - Draft Details Downloaded · Campaign - Follow-On Blocked · Ordinances - Draft Details Status Updated · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked · Briefing Assistant - Agenda Submission Failed · Dashboard - Campaign Plan: Plan Shared

**Too new to judge (48)**: instrumented in the last 30 days and not fired yet, so not flagged: Civic Panel - Goal Reached · Civic Panel - Membership Changed · Civic Panel - Panel Viewed · Civic Panel - Plan Created · Civic Panel - Plan Updated · Civic Panel - Step Completed · Civic Panel - Step Opened · Civic Panel - Step Skipped · Civic Panel - Step Started · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Recorded · Issue Capture - Memo Skipped · Issue Capture - Memo Uploaded · Issue Capture - Pending Memo Confirmed · Issue Capture - Report Viewed · Issue Capture - Synthesis Completed · Issue Capture - Synthesis Requested · Issue Capture - Tag Accepted · Issue Capture - Tag Dismissed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Check State Changed · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Results Viewed · Priorities - Under-Heard Group Targeted · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed

### Changes since last run

- new: 22 (see flagged table)
- escalated: none
- resolved: none
- still open: 38 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 515/634 (81%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): 10DLC - Compliance Submission Blocked · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 100 (not listed).

### Watchlist proposals (self-healing)

20 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Robocall - Canceled", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - SMS Cutoff Notice Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - SMS Cutoff Notice Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Polls - Poll Created", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Robocall - Reminder", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - List Boundary Saved", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - EIN: Click email me these steps", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
```
(5 more — see the JSON report.)

## 2026-10-16

Basis: complete weeks before 2026-10-12. 712 events — active 333, retired 147, deprecating 80, instrumented_never_observed 48, system 39, code_unknown 34, dormant 31. 38 flagged (14 priority in 3 cause(s), 24 dormant tail).

### Flagged (by cause)

- **intent divergence** — 2 event(s) · elevated: Serve Onboarding - Know Your Constituents Completed, Serve Onboarding - Know Your Constituents Viewed
  Serve Onboarding - Know Your Constituents Completed · Serve Onboarding - Know Your Constituents Viewed
- **dormant, elevated** — 7 event(s) · elevated: Community Issues - Ask AI Started, Poll - Results Synthesis Complete, Pro Upgrade - Texting Setup Banner: Click Start, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Poll - Results Synthesis Complete · Pro Upgrade - Texting Setup Banner: Click Start · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 5 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Ordinances - Draft Details Deleted · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (14)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Completed | deprecating | yes | 30d=10; last_seen 2026-10-14; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Know Your Constituents Viewed | deprecating | yes | 30d=10; last_seen 2026-10-14; PR https://github.com/thegoodparty/omni/pull/323 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Pro Upgrade - Texting Setup Banner: Click Start | dormant | yes | 30d=0; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/1114 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (24)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Payment - Completed · Pro Upgrade - Texting Setup Banner Viewed · Content Builder: Generation Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · AI Assistant - Response Completed · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Running Against: Click Save · Content Builder: Generation Started · AI Assistant - Response Failed · Dashboard - Campaign Plan: Plan Shared · Briefing Assistant - Agenda Submission Failed · Ordinances - Draft Details Status Updated · Constituent Data - Note Added · Campaign - Follow-On Blocked · Briefing Assistant - Attachment Clicked

**Too new to judge (43)**: instrumented in the last 30 days and not fired yet, so not flagged: 10DLC - Compliance Submission Blocked · Chief Of Staff - Task Completed · Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Recorded · Issue Capture - Memo Skipped · Issue Capture - Memo Uploaded · Issue Capture - Pending Memo Confirmed · Issue Capture - Report Viewed · Issue Capture - Synthesis Completed · Issue Capture - Synthesis Requested · Issue Capture - Tag Accepted · Issue Capture - Tag Dismissed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Outreach - SMS Cutoff Notice Completed · Outreach - SMS Cutoff Notice Viewed · Polls - Gather More Started · Priorities - Check State Changed · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Priority Created · Pro Upgrade - SMS Cutoff Notice Completed · Pro Upgrade - SMS Cutoff Notice Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed

### Changes since last run

- new: Content Builder: Generation Completed, Content Builder: Generation Started, Pro Upgrade - Texting Setup Banner Viewed, Pro Upgrade - Texting Setup Banner: Click Start, Serve Onboarding - Know Your Constituents Completed, Serve Onboarding - Know Your Constituents Viewed
- escalated: none
- resolved: Content Builder - Editor: Click Copy, Content Builder - Editor: Click Rename, Content Builder: Click Content, Content Builder: Click Continue Questions, Content Builder: Click Generate, Content Builder: Close Additional Inputs, Content Builder: Select Template, Navigation - Dashboard: Click Content Builder, Serve Onboarding - Office Completed, Serve Onboarding - Office Viewed, Serve Onboarding - Party Designation Blocked, ai_content_generation_start
- still open: 32 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 513/625 (82%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 94 (not listed).

### Watchlist proposals (self-healing)

15 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Data - List Boundary Saved", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - EIN: Click email me these steps", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Flow Started", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Task Completed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Robocall - Send Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Door Knocking - Canvassing Totals Updated", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-10-12

Basis: complete weeks before 2026-10-12. 702 events — active 334, retired 138, deprecating 78, instrumented_never_observed 42, system 39, code_unknown 32, dormant 30, orphaned_firing 9. 44 flagged (23 priority in 3 cause(s), 21 dormant tail).

### Flagged (by cause)

- **declared not-in-use, still firing** — 9 event(s)
  Content Builder - Editor: Click Copy · Content Builder - Editor: Click Rename · Content Builder: Click Content · Content Builder: Click Continue Questions · Content Builder: Click Generate · Content Builder: Close Additional Inputs · Content Builder: Select Template · Navigation - Dashboard: Click Content Builder · ai_content_generation_start
- **dormant, elevated** — 9 event(s) · elevated: Community Issues - Ask AI Started, Poll - Results Synthesis Complete, Serve Onboarding - Office Completed, Serve Onboarding - Office Viewed, Serve Onboarding - Party Designation Blocked, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Poll - Results Synthesis Complete · Serve Onboarding - Office Completed · Serve Onboarding - Office Viewed · Serve Onboarding - Party Designation Blocked · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 5 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Ordinances - Draft Details Deleted · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (23)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=31; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=10; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=6; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=5; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=2; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=2; last_seen 2026-09-13; PR https://github.com/thegoodparty/gp-webapp/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=1; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=1; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=1; last_seen 2026-09-13 | declared not-in-use but still firing |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/gp-api/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Office Viewed | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Serve Onboarding - Office Completed | dormant | yes | 30d=0; last_seen 2026-09-11; PR https://github.com/thegoodparty/omni/pull/323 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (21)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Payment - Completed · Polls - Expand Poll Recommendations Completed · Profile - Running Against: Click Add New · AI Assistant - Response Completed · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Profile - Running Against: Submit Add New · Polls - Expand Poll Review Viewed · question_complete · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Running Against: Click Save · AI Assistant - Response Failed · Briefing Assistant - Agenda Submission Failed · Ordinances - Draft Details Status Updated · Constituent Data - Note Added · Campaign - Follow-On Blocked · Dashboard - Campaign Plan: Plan Shared · Briefing Assistant - Attachment Clicked

**Too new to judge (37)**: instrumented in the last 30 days and not fired yet, so not flagged: Chief Of Staff - Citation Opened · Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Memo Confirmed · Issue Capture - Memo Queued Offline · Issue Capture - Memo Recorded · Issue Capture - Memo Skipped · Issue Capture - Memo Uploaded · Issue Capture - Pending Memo Confirmed · Issue Capture - Report Viewed · Issue Capture - Synthesis Completed · Issue Capture - Synthesis Requested · Issue Capture - Tag Accepted · Issue Capture - Tag Dismissed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Priorities - Check State Changed · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Priority Created · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed

### Changes since last run

- new: Ordinances - Draft Details Status Updated, Poll - Results Synthesis Complete, Profile - Running Against: Click Add New, Profile - Running Against: Click Save, Profile - Running Against: Submit Add New, Serve Onboarding - Office Completed, Serve Onboarding - Office Viewed, question_complete
- escalated: none
- resolved: Candidate Website - Selected domain, Candidate Website - Started, Candidate Website - Started domain selection, Candidate Website - Unpublished, Contacts - Outreach Timeline Viewed, Navigation - Dashboard: Click Community, Onboarding - User Created, Profile - Running Against: Cancel Add New, Profile - Running Against: Cancel Edit, Profile - Running Against: Click Delete, Profile - Top Issues: Cancel Edit
- still open: 36 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 511/621 (82%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 92 (not listed).

### Watchlist proposals (self-healing)

15 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Data - List Boundary Saved", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Pro Upgrade - EIN: Click email me these steps", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Flow Started", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Task Completed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Robocall - Send Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Door Knocking - Canvassing Totals Updated", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-10-08

Basis: complete weeks before 2026-10-05. 693 events — active 331, retired 126, deprecating 79, system 39, code_unknown 39, instrumented_never_observed 37, dormant 33, orphaned_firing 9. 47 flagged (21 priority in 3 cause(s), 26 dormant tail).

### Flagged (by cause)

- **declared not-in-use, still firing** — 9 event(s)
  Content Builder - Editor: Click Copy · Content Builder - Editor: Click Rename · Content Builder: Click Content · Content Builder: Click Continue Questions · Content Builder: Click Generate · Content Builder: Close Additional Inputs · Content Builder: Select Template · Navigation - Dashboard: Click Content Builder · ai_content_generation_start
- **dormant, elevated** — 7 event(s) · elevated: Community Issues - Ask AI Started, Onboarding - User Created, Serve Onboarding - Party Designation Blocked, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Onboarding - User Created · Serve Onboarding - Party Designation Blocked · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 5 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Ordinances - Draft Details Deleted · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (21)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=142; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=39; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=36; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=25; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=18; last_seen 2026-09-13; PR https://github.com/thegoodparty/gp-webapp/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=14; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=5; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=5; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=3; last_seen 2026-09-13 | declared not-in-use but still firing |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/gp-api/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (26)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Account - Pro Subscription Confirmed · Payment - Completed · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · AI Assistant - Response Completed · Contacts - Outreach Timeline Viewed · Campaign - Follow-On Blocked · AI Assistant - Response Failed · Briefing Assistant - Agenda Submission Failed · Dashboard - Campaign Plan: Plan Shared · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

**Too new to judge (32)**: instrumented in the last 30 days and not fired yet, so not flagged: Chief Of Staff - Citation Opened · Constituent Data - Follow Up List Created · Constituent Feedback - Issue Captured · Constituent Feedback - Issue Confirmed · Constituent Feedback - Issue Skipped · Issue Capture - Synthesis Completed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Priorities - Check State Changed · Priorities - List Viewed · Priorities - Message Sent · Priorities - Plan Completed · Priorities - Priority Archived · Priorities - Priority Created · Priorities - Priority Viewed · Priorities - Step State Changed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Voter Outreach - Recommended List Failed

### Changes since last run

- new: Profile - Running Against: Click Edit, Profile - Running Against: Submit Edit
- escalated: none
- resolved: Pro Upgrade - Membership Banner Viewed, Pro Upgrade - Membership Banner: Click, Pro Upgrade - Membership Chip Viewed, Pro Upgrade - Pitch Viewed, Pro Upgrade - Pitch: Click join
- still open: 45 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 504/600 (84%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 78 (not listed).

### Watchlist proposals (self-healing)

13 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Pro Upgrade - EIN: Click email me these steps", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Flow Started", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Task Completed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Robocall - Send Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Door Knocking - Canvassing Totals Updated", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-10-05

Basis: complete weeks before 2026-10-05. 662 events — active 328, retired 126, deprecating 79, system 39, dormant 31, instrumented_never_observed 30, code_unknown 20, orphaned_firing 9. 50 flagged (26 priority in 4 cause(s), 24 dormant tail).

### Flagged (by cause)

- **declared not-in-use, still firing** — 9 event(s)
  Content Builder - Editor: Click Copy · Content Builder - Editor: Click Rename · Content Builder: Click Content · Content Builder: Click Continue Questions · Content Builder: Click Generate · Content Builder: Close Additional Inputs · Content Builder: Select Template · Navigation - Dashboard: Click Content Builder · ai_content_generation_start
- **intent divergence** — 5 event(s)
  Pro Upgrade - Membership Banner Viewed · Pro Upgrade - Membership Banner: Click · Pro Upgrade - Membership Chip Viewed · Pro Upgrade - Pitch Viewed · Pro Upgrade - Pitch: Click join
- **dormant, elevated** — 7 event(s) · elevated: Community Issues - Ask AI Started, Onboarding - User Created, Serve Onboarding - Party Designation Blocked, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Onboarding - User Created · Serve Onboarding - Party Designation Blocked · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 5 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Ordinances - Draft Details Deleted · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (26)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=212; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=64; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=52; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=35; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=28; last_seen 2026-09-13; PR https://github.com/thegoodparty/gp-webapp/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=10; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=7; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=4; last_seen 2026-09-13 | declared not-in-use but still firing |
| 5 intent divergence | Pro Upgrade - Membership Chip Viewed | deprecating |  | 30d=122; last_seen 2026-10-02; PR https://github.com/thegoodparty/omni/pull/1962 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Membership Banner Viewed | deprecating |  | 30d=94; last_seen 2026-10-02; PR https://github.com/thegoodparty/omni/pull/1962 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Membership Banner: Click | deprecating |  | 30d=3; last_seen 2026-10-01; PR https://github.com/thegoodparty/omni/pull/1962 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Pitch Viewed | deprecating |  | 30d=1; last_seen 2026-10-01; PR https://github.com/thegoodparty/omni/pull/1962 | declared in-use but code removed + quiet |
| 5 intent divergence | Pro Upgrade - Pitch: Click join | deprecating |  | 30d=1; last_seen 2026-10-01; PR https://github.com/thegoodparty/omni/pull/1962 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/gp-api/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

**Dormant tail (24)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Account - Pro Subscription Confirmed · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Candidate Website - Started domain selection · AI Assistant - Response Failed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Profile - Top Issues: Cancel Edit · Payment - Completed · Contacts - Outreach Timeline Viewed · Dashboard - Campaign Plan: Plan Shared · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Campaign - Follow-On Blocked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked · Briefing Assistant - Agenda Submission Failed

**Too new to judge (25)**: instrumented in the last 30 days and not fired yet, so not flagged: Chief Of Staff - Attached Document Queried · Chief Of Staff - Citation Opened · Chief Of Staff - Compose Handoff Opened · Chief Of Staff - Link Submitted · Constituent Data - Follow Up Changed · Constituent Data - Follow Up List Created · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Pro Upgrade - EIN: Click email me these steps · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Voter Outreach - Recommended List Failed

### Changes since last run

- new: none
- escalated: Pro Upgrade - Membership Banner Viewed, Pro Upgrade - Membership Banner: Click, Pro Upgrade - Membership Chip Viewed, Pro Upgrade - Pitch Viewed, Pro Upgrade - Pitch: Click join
- resolved: 126 (see flagged table)
- still open: 45 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 498/593 (84%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Outreach - Campaign Completed · Outreach - Door Knocking Door Logged · Outreach - Phone Banking Call Logged · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded
- Other non-system events missing a description: 76 (not listed).

### Watchlist proposals (self-healing)

12 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Pro Upgrade - Verification Submitted Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Completed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Banner Clicked", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro: Click continue", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Verification Intro Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Upgrade Interstitial Dismissed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Flow Started", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Task Completed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Robocall - Send Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Door Knocking - Canvassing Totals Updated", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-10-01

Basis: complete weeks before 2026-09-28. 683 events — active 338, retired 127, instrumented_never_observed 79, dormant 57, system 39, deprecating 33, orphaned_firing 9, code_unknown 1. 176 flagged (142 priority in 10 cause(s), 5 counter blind spot(s), 29 dormant tail).

### Registry vs semantic layer

**Case 1, omni is behind the declaration**
- 'win_activated_users' declares Outreach - Campaign Completed, but no behavior surface or watchlist row names it. Add it to the behavior that answers this metric.
- 'win_activated_users' declares Outreach - Door Knocking Door Logged, but no behavior surface or watchlist row names it. Add it to the behavior that answers this metric.
- 'win_activated_users' declares Outreach - Phone Banking Call Logged, but no behavior surface or watchlist row names it. Add it to the behavior that answers this metric.
- voter_outreach_scheduled.door_knocking_walk_completed names Voter Outreach - Campaign Completed, which 'win_activated_users' marks historical. Point it at Outreach - Campaign Completed, Outreach - Door Knocking Door Logged, Outreach - Phone Banking Call Logged, Voter Outreach - Campaign Scheduled.

Triage: `/triage-instrumentation-gaps`, Queue C.

### Flagged (by cause)

- **declared not-in-use, still firing** — 10 event(s)
  Content Builder - Editor: Click Copy · Content Builder - Editor: Click Rename · Content Builder: Click Content · Content Builder: Click Continue Questions · Content Builder: Click Generate · Content Builder: Close Additional Inputs · Content Builder: Select Template · Navigation - Dashboard: Click Content Builder · Settings - Personal Info: Click Upload · ai_content_generation_start
- **call sites removed on 2026-09-01** — 21 event(s) · elevated: Campaign Plan V2 - Community Events Generation Completed, Campaign Plan V2 - Community Events Generation Started, Dashboard - Campaign Plan Generation Completed, Onboarding V2 - Campaign Manager Clicked, Onboarding V2 - Community Events Displayed, Onboarding V2 - Community Events Requested, Onboarding V2 - Community Events Results Received, Onboarding V2 - Media Displayed, Onboarding V2 - Media Requested, Onboarding V2 - Media Results Received, Onboarding V2 - Plan Downloaded, Onboarding V2 - Plan Shared, Onboarding V2 - Strategic Landscape Displayed, Onboarding V2 - Strategic Landscape Requested, Onboarding V2 - Strategic Landscape Results Received
  Campaign Plan V2 - Community Events Generation Completed · Campaign Plan V2 - Community Events Generation Started · Candidacy - Campaign Completed · Candidacy - Debrief Clicked · Dashboard - Campaign Plan Generation Completed · Dashboard - Campaign Plan Task CTA Clicked · Dashboard - Campaign Plan View Mode Toggled · Dashboard - Campaign Plan Week Navigated · Onboarding V2 - Campaign Manager Clicked · Onboarding V2 - Community Events Displayed · Onboarding V2 - Community Events Requested · Onboarding V2 - Community Events Results Received · Onboarding V2 - Media Displayed · Onboarding V2 - Media Requested · Onboarding V2 - Media Results Received · Onboarding V2 - Plan Downloaded · Onboarding V2 - Plan Shared · Onboarding V2 - Strategic Landscape Displayed · Onboarding V2 - Strategic Landscape Requested · Onboarding V2 - Strategic Landscape Results Received · Outreach - Action Clicked
- **call sites removed on 2026-09-08** — 9 event(s)
  Schedule Text Campaign - Audience: Check Age · Schedule Text Campaign - Script: Click Add your own script · Schedule Text Campaign - Script: Click Use a saved script · Schedule Text Campaign - Script: Select Saved Script · Schedule Text Campaign - Script: Submit added script · Schedule Text Campaign: Back · Schedule Text Campaign: Exit · Schedule Text Campaign: Next · Voter Outreach - Payment Started
- **call sites removed on 2026-04-20** — 1 event(s)
  Account - Password Reset Requested
- **call sites removed on 2026-07-16** — 1 event(s) · elevated: Onboarding V2 - Voter Insights Completed
  Onboarding V2 - Voter Insights Completed
- **call sites removed on unknown** — 1 event(s) · elevated: Onboarding V2 - Voter Insights Viewed
  Onboarding V2 - Voter Insights Viewed
- **anomaly drop** — 1 event(s) · elevated: Voter Data - Contact Status Changed
  Voter Data - Contact Status Changed
- **intent divergence** — 11 event(s) · elevated: Onboarding V2 - Resources Completed, Onboarding V2 - Resources Viewed, Serve Onboarding - Magic Link Activated, Serve Onboarding - Magic Link Sent, Win Onboarding - Magic Link Sent
  Community Issues - High Priority Trending Issue Created · Dashboard - Campaign Plan: Community Events Displayed · Dashboard - Campaign Plan: Community Events Requested · Dashboard - Campaign Plan: Community Events Results Received · Onboarding V2 - Resources Completed · Onboarding V2 - Resources Viewed · Profile - Policy Priorities: Click Save · Profile - Why Running: Click Save · Serve Onboarding - Magic Link Activated · Serve Onboarding - Magic Link Sent · Win Onboarding - Magic Link Sent
- **dormant, elevated** — 8 event(s) · elevated: Community Issues - Ask AI Started, Dashboard - Campaign Plan: Campaign Manager Clicked, Onboarding - User Created, Serve Onboarding - Party Designation Blocked, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Community Issues - Ask AI Started · Dashboard - Campaign Plan: Campaign Manager Clicked · Onboarding - User Created · Serve Onboarding - Party Designation Blocked · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 79 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Constituent Data - Follow Up Changed · Constituent Data - Follow Up List Created · Constituent Outreach - Campaign Completed · Constituent Outreach - Campaign Created · Constituent Outreach - Door Knocking Do Not Knock Cleared · Constituent Outreach - Door Knocking Door Logged · Constituent Outreach - Door Knocking List Created · Constituent Outreach - Door Knocking List Deleted · Constituent Outreach - Door Knocking List Edited · Constituent Outreach - Door Knocking Not A Voter Reason Cleared · Constituent Outreach - Door Knocking Not A Voter Reason Set · Constituent Outreach - Door Knocking Route Build Failed · Constituent Outreach - Door Knocking Session Abandoned · Constituent Outreach - Door Knocking Session Completed · Constituent Outreach - Door Knocking Session Started · Constituent Outreach - Phone Banking Call List Created · Constituent Outreach - Phone Banking Call Logged · Constituent Outreach - Phone Banking Call Sheet Downloaded · Constituent Outreach - Phone Banking Contact Viewed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Door Knocking Do Not Knock Cleared · Outreach - Door Knocking List Deleted · Outreach - Door Knocking List Edited · Outreach - Door Knocking Not A Voter Reason Cleared · Outreach - Door Knocking Not A Voter Reason Set · Outreach - Door Knocking Route Build Failed · Outreach - Door Knocking Session Completed · Outreach - Draft Deleted · Outreach - Draft Resumed · Outreach - Draft Saved · Outreach - Gate Banner Viewed · Outreach - Gate Explainer Viewed · Outreach - Gate Explainer: Click CTA · Pro Upgrade - EIN: Click email me these steps · Pro Upgrade - Flow Started · Pro Upgrade - Interstitial Viewed · Pro Upgrade - Interstitial: Click join · Pro Upgrade - Interstitial: Click maybe later · Pro Upgrade - Membership Banner Viewed · Pro Upgrade - Membership Banner: Click · Pro Upgrade - Membership Chip Viewed · Pro Upgrade - Membership Chip: Click · Pro Upgrade - Pitch Viewed · Pro Upgrade - Pitch: Click continue without Pro · Pro Upgrade - Pitch: Click join · Pro Upgrade - Verification Intro Viewed · Pro Upgrade - Verification Intro: Click continue · Pro Upgrade - Verification Submitted Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Voter Outreach - Campaign Created · Voter Outreach - Door Knocking Do Not Knock Cleared · Voter Outreach - Door Knocking Door Logged · Voter Outreach - Door Knocking List Created · Voter Outreach - Door Knocking List Deleted · Voter Outreach - Door Knocking List Edited · Voter Outreach - Door Knocking Not A Voter Reason Cleared · Voter Outreach - Door Knocking Not A Voter Reason Set · Voter Outreach - Door Knocking Route Build Failed · Voter Outreach - Door Knocking Session Abandoned · Voter Outreach - Door Knocking Session Completed · Voter Outreach - Door Knocking Session Started · Voter Outreach - Phone Banking Call Logged · Voter Outreach - Phone Banking Contact Viewed · Voter Outreach - Recommended List Failed · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (147)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=1270; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=519; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=356; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=171; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=58; last_seen 2026-09-08; call_sites=0 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=320; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=113; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=99; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=71; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=51; last_seen 2026-09-13; PR https://github.com/thegoodparty/gp-webapp/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=39; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=28; last_seen 2026-09-29 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=15; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=15; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=5; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=668; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=291; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=195; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=119; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=69; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=50; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=49; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=48; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/gp-webapp/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=40; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=5; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=5; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-api/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=4; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-api/pull/1774 |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/920 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/gp-webapp/pull/710 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | dormant |  | 30d=0; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/1720 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | dormant |  | 30d=0; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | dormant |  | 30d=0; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/gp-webapp/pull/2002 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Status Changed | active | yes | 30d=176; week 4 vs base 83.2; last_seen 2026-09-26 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/gp-webapp/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/gp-webapp/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/gp-webapp/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/gp-webapp/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/gp-api/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/gp-webapp/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/gp-webapp/pull/1022 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Outreach - Campaign Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Campaign Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Door Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Not A Voter Reason Set | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Route Build Failed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Abandoned | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Started | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call Sheet Downloaded | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Chat Message Sent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Chat Opened | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Not A Voter Reason Set | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Route Build Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Door Knocking Session Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2215 |  |
| 7 instrumented, never observed | Outreach - Draft Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Draft Resumed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Draft Saved | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Explainer Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Explainer: Click CTA | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - EIN: Click email me these steps | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Flow Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2247 |  |
| 7 instrumented, never observed | Pro Upgrade - Interstitial Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2250 |  |
| 7 instrumented, never observed | Pro Upgrade - Interstitial: Click join | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2250 |  |
| 7 instrumented, never observed | Pro Upgrade - Interstitial: Click maybe later | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2250 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Voter Outreach - Campaign Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Door Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Not A Voter Reason Set | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Route Build Failed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Abandoned | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Started | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Phone Banking Call Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Phone Banking Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Recommended List Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2136 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

### Counter blind spots (our tooling, not the product)

5 event(s) fire normally with zero counted call sites. That is the call-site counter failing to see an aliased or wrapped reference, not an instrumentation problem: fix the counter. Kept out of the triage queue above so it does not compete with product findings.

Schedule Text Campaign - Audience: Enter Audience Request · Schedule Text Campaign - Audience: Check Audience · Schedule Text Campaign - Audience: Check Political Party · Schedule Text Campaign - Audience: Check Gender · Schedule Text Campaign - Script: Click Generate a new script

**Dormant tail (29)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Account - Pro Subscription Confirmed · Payment - Completed · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Polls - Expand Poll Recommendations Viewed · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · AI Assistant - Response Completed · Person Profile Claim CTA Submitted · Dashboard - Campaign Plan: Plan Shared · Campaign - Follow-On Blocked · Contacts - Outreach Timeline Viewed · Briefing Assistant - Agenda Submission Failed · AI Assistant - Response Failed · Click to Call Phone Submitted · Click to Call CTA Clicked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Outreach - Door Knocking Do Not Knock Cleared, Outreach - Door Knocking List Deleted, Outreach - Door Knocking List Edited, Outreach - Door Knocking Not A Voter Reason Cleared, Outreach - Door Knocking Not A Voter Reason Set, Outreach - Door Knocking Route Build Failed, Outreach - Door Knocking Session Completed, Pro Upgrade - Flow Started, Pro Upgrade - Interstitial Viewed, Pro Upgrade - Interstitial: Click join, Pro Upgrade - Interstitial: Click maybe later
- escalated: Dashboard - Campaign Plan View Mode Toggled, Dashboard - Campaign Plan Week Navigated
- resolved: Contacts - Assistant Message Sent, Dashboard - Campaign Task Completed, Dashboard - Campaign Task Status Updated, Door Knocking - Door Logged, Door Knocking - List Edited, Door Knocking - Not A Voter Reason Set, Polls - Constituent Data Unavailable Viewed, Polls - Poll Question Optimized, Serve Onboarding - Poll Image Uploaded
- still open: 163 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 488/565 (86%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Hold Failed · Robocall - Hold Placed · Robocall - Receipt · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Campaign Completed
- Other non-system events missing a description: 63 (not listed).

### Watchlist proposals (self-healing)

4 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Dashboard - Campaign Task Completed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Robocall - Send Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Door Knocking - Canvassing Totals Updated", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-28

Basis: complete weeks before 2026-09-28. 658 events — active 334, retired 127, instrumented_never_observed 69, dormant 61, system 39, deprecating 18, orphaned_firing 9, code_unknown 1. 174 flagged (136 priority in 10 cause(s), 5 counter blind spot(s), 33 dormant tail).

### Flagged (by cause)

- **declared not-in-use, still firing** — 11 event(s)
  Content Builder - Editor: Click Copy · Content Builder - Editor: Click Rename · Content Builder: Click Content · Content Builder: Click Continue Questions · Content Builder: Click Generate · Content Builder: Close Additional Inputs · Content Builder: Select Template · Door Knocking - Door Logged · Navigation - Dashboard: Click Content Builder · Settings - Personal Info: Click Upload · ai_content_generation_start
- **call sites removed on 2026-09-01** — 22 event(s) · elevated: Campaign Plan V2 - Community Events Generation Completed, Campaign Plan V2 - Community Events Generation Started, Dashboard - Campaign Plan Generation Completed, Dashboard - Campaign Task Status Updated, Onboarding V2 - Campaign Manager Clicked, Onboarding V2 - Community Events Displayed, Onboarding V2 - Community Events Requested, Onboarding V2 - Community Events Results Received, Onboarding V2 - Media Displayed, Onboarding V2 - Media Requested, Onboarding V2 - Media Results Received, Onboarding V2 - Plan Downloaded, Onboarding V2 - Plan Shared, Onboarding V2 - Strategic Landscape Displayed, Onboarding V2 - Strategic Landscape Requested, Onboarding V2 - Strategic Landscape Results Received
  Campaign Plan V2 - Community Events Generation Completed · Campaign Plan V2 - Community Events Generation Started · Candidacy - Campaign Completed · Candidacy - Debrief Clicked · Dashboard - Campaign Plan Generation Completed · Dashboard - Campaign Plan Task CTA Clicked · Dashboard - Campaign Plan View Mode Toggled · Dashboard - Campaign Plan Week Navigated · Dashboard - Campaign Task Status Updated · Onboarding V2 - Campaign Manager Clicked · Onboarding V2 - Community Events Displayed · Onboarding V2 - Community Events Requested · Onboarding V2 - Community Events Results Received · Onboarding V2 - Media Displayed · Onboarding V2 - Media Requested · Onboarding V2 - Media Results Received · Onboarding V2 - Plan Downloaded · Onboarding V2 - Plan Shared · Onboarding V2 - Strategic Landscape Displayed · Onboarding V2 - Strategic Landscape Requested · Onboarding V2 - Strategic Landscape Results Received · Outreach - Action Clicked
- **call sites removed on 2026-09-08** — 9 event(s)
  Schedule Text Campaign - Audience: Check Age · Schedule Text Campaign - Script: Click Add your own script · Schedule Text Campaign - Script: Click Use a saved script · Schedule Text Campaign - Script: Select Saved Script · Schedule Text Campaign - Script: Submit added script · Schedule Text Campaign: Back · Schedule Text Campaign: Exit · Schedule Text Campaign: Next · Voter Outreach - Payment Started
- **call sites removed on 2026-04-20** — 1 event(s)
  Account - Password Reset Requested
- **call sites removed on 2026-07-16** — 1 event(s) · elevated: Onboarding V2 - Voter Insights Completed
  Onboarding V2 - Voter Insights Completed
- **call sites removed on unknown** — 1 event(s) · elevated: Onboarding V2 - Voter Insights Viewed
  Onboarding V2 - Voter Insights Viewed
- **anomaly drop** — 1 event(s) · elevated: Voter Data - Contact Status Changed
  Voter Data - Contact Status Changed
- **intent divergence** — 11 event(s) · elevated: Onboarding V2 - Resources Completed, Onboarding V2 - Resources Viewed, Serve Onboarding - Magic Link Activated, Serve Onboarding - Magic Link Sent, Win Onboarding - Magic Link Sent
  Community Issues - High Priority Trending Issue Created · Dashboard - Campaign Plan: Community Events Displayed · Dashboard - Campaign Plan: Community Events Requested · Dashboard - Campaign Plan: Community Events Results Received · Onboarding V2 - Resources Completed · Onboarding V2 - Resources Viewed · Profile - Policy Priorities: Click Save · Profile - Why Running: Click Save · Serve Onboarding - Magic Link Activated · Serve Onboarding - Magic Link Sent · Win Onboarding - Magic Link Sent
- **dormant, elevated** — 10 event(s) · elevated: Account - Pro Subscription Confirmed, Community Issues - Ask AI Started, Dashboard - Campaign Plan: Campaign Manager Clicked, Onboarding - User Created, Serve Onboarding - Party Designation Blocked, Serve Onboarding - Poll Image Uploaded, Serve Onboarding - SMS Poll Creation Failed, Serve Onboarding - SMS Poll Sent, Serve Onboarding - Success Page Viewed, Voter Data - Activity List Created
  Account - Pro Subscription Confirmed · Community Issues - Ask AI Started · Dashboard - Campaign Plan: Campaign Manager Clicked · Onboarding - User Created · Serve Onboarding - Party Designation Blocked · Serve Onboarding - Poll Image Uploaded · Serve Onboarding - SMS Poll Creation Failed · Serve Onboarding - SMS Poll Sent · Serve Onboarding - Success Page Viewed · Voter Data - Activity List Created
- **instrumented, never observed** — 69 event(s)
  Community Issues - Dispatch Skipped · Constituent Data - Activity List Created · Constituent Data - Follow Up Changed · Constituent Data - Follow Up List Created · Constituent Outreach - Campaign Completed · Constituent Outreach - Campaign Created · Constituent Outreach - Door Knocking Do Not Knock Cleared · Constituent Outreach - Door Knocking Door Logged · Constituent Outreach - Door Knocking List Created · Constituent Outreach - Door Knocking List Deleted · Constituent Outreach - Door Knocking List Edited · Constituent Outreach - Door Knocking Not A Voter Reason Cleared · Constituent Outreach - Door Knocking Not A Voter Reason Set · Constituent Outreach - Door Knocking Route Build Failed · Constituent Outreach - Door Knocking Session Abandoned · Constituent Outreach - Door Knocking Session Completed · Constituent Outreach - Door Knocking Session Started · Constituent Outreach - Phone Banking Call List Created · Constituent Outreach - Phone Banking Call Logged · Constituent Outreach - Phone Banking Call Sheet Downloaded · Constituent Outreach - Phone Banking Contact Viewed · Dashboard - Campaign Task Completed · Ordinances - Bug Report Errored · Ordinances - Bug Report Submitted · Ordinances - Draft Chat Message Sent · Ordinances - Draft Chat Opened · Ordinances - Draft Details Deleted · Ordinances - New Ordinance Created · Ordinances - New Ordinance Errored · Outreach - Draft Deleted · Outreach - Draft Resumed · Outreach - Draft Saved · Outreach - Gate Banner Viewed · Outreach - Gate Explainer Viewed · Outreach - Gate Explainer: Click CTA · Pro Upgrade - EIN: Click email me these steps · Pro Upgrade - Membership Banner Viewed · Pro Upgrade - Membership Banner: Click · Pro Upgrade - Membership Chip Viewed · Pro Upgrade - Membership Chip: Click · Pro Upgrade - Pitch Viewed · Pro Upgrade - Pitch: Click continue without Pro · Pro Upgrade - Pitch: Click join · Pro Upgrade - Verification Intro Viewed · Pro Upgrade - Verification Intro: Click continue · Pro Upgrade - Verification Submitted Viewed · Questions - Fun Fact Completed · Questions - Fun Fact Viewed · Questions - Occupation Completed · Questions - Occupation Viewed · Questions - Past Experience Completed · Questions - Past Experience Viewed · Voter Outreach - Campaign Created · Voter Outreach - Door Knocking Do Not Knock Cleared · Voter Outreach - Door Knocking Door Logged · Voter Outreach - Door Knocking List Created · Voter Outreach - Door Knocking List Deleted · Voter Outreach - Door Knocking List Edited · Voter Outreach - Door Knocking Not A Voter Reason Cleared · Voter Outreach - Door Knocking Not A Voter Reason Set · Voter Outreach - Door Knocking Route Build Failed · Voter Outreach - Door Knocking Session Abandoned · Voter Outreach - Door Knocking Session Completed · Voter Outreach - Door Knocking Session Started · Voter Outreach - Phone Banking Call Logged · Voter Outreach - Phone Banking Contact Viewed · Voter Outreach - Recommended List Failed · Win - Opponent Activity Viewed · Win - Self Research Completed

<details><summary>Per-event detail (141)</summary>

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=1471; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=647; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=435; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=218; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=69; last_seen 2026-09-08; call_sites=0 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=373; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Door Knocking - Door Logged | active |  | 30d=299; last_seen 2026-09-27; PR https://github.com/thegoodparty/omni/pull/1220 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=129; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=126; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=93; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=59; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=54; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=27; last_seen 2026-09-27 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=20; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=15; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=5; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=804; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=382; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=242; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=126; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=93; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=70; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=61; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=55; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=42; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=19; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=11; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=10; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active | yes | 30d=6; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=1; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | dormant |  | 30d=0; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 3 anomaly drop, active (elevated) | Voter Data - Contact Status Changed | active | yes | 30d=336; week 4 vs base 83.2; last_seen 2026-09-26 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 6 dormant (elevated) | Voter Data - Activity List Created | dormant | yes | 30d=0; last_seen 2026-08-25; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Constituent Outreach - Campaign Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Campaign Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Door Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Not A Voter Reason Set | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Route Build Failed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Abandoned | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Door Knocking Session Started | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Call Sheet Downloaded | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Outreach - Phone Banking Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Dashboard - Campaign Task Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Bug Report Submitted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Chat Message Sent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Chat Opened | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Ordinances - New Ordinance Errored | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Outreach - Draft Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Draft Resumed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Draft Saved | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Explainer Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Outreach - Gate Explainer: Click CTA | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - EIN: Click email me these steps | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Questions - Fun Fact Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Fun Fact Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Occupation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Questions - Past Experience Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2122 |  |
| 7 instrumented, never observed | Voter Outreach - Campaign Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Do Not Knock Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Door Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Created | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Deleted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking List Edited | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Not A Voter Reason Cleared | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Not A Voter Reason Set | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Route Build Failed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Abandoned | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Door Knocking Session Started | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Phone Banking Call Logged | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Phone Banking Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - Recommended List Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/2136 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

</details>

### Counter blind spots (our tooling, not the product)

5 event(s) fire normally with zero counted call sites. That is the call-site counter failing to see an aliased or wrapped reference, not an instrumentation problem: fix the counter. Kept out of the triage queue above so it does not compete with product findings.

Schedule Text Campaign - Audience: Enter Audience Request · Schedule Text Campaign - Audience: Check Audience · Schedule Text Campaign - Audience: Check Political Party · Schedule Text Campaign - Audience: Check Gender · Schedule Text Campaign - Script: Click Generate a new script

**Dormant tail (33)** — code present, 0 fires/30d, not elevated: Dashboard - Campaign Plan: Plan Shared · Candidate Website - Unpublished · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Started domain selection · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Payment - Completed · AI Assistant - Response Failed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Contacts - Assistant Message Sent · Person Profile Claim CTA Submitted · Polls - Poll Question Optimized · Briefing Assistant - Agenda Submission Failed · Campaign - Follow-On Blocked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked · Polls - Constituent Data Unavailable Viewed · Door Knocking - Not A Voter Reason Set · Door Knocking - List Edited · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: 60 (see flagged table)
- escalated: Outreach - Action Clicked
- resolved: Candidate Website - Edited, Outreach - Door Knocking: Complete, Outreach - Phone Banking: Complete, Outreach - Social Media: Complete
- still open: 113 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 465/550 (85%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Manual Office Viewed · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Data - Contact Searched · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Campaign Approved · Voter Outreach - Campaign Scheduled · Voter Outreach - Phone Banking Call List Created · Voter Outreach - Phone Banking Call Sheet Downloaded · Voter Outreach - Recommended List Accepted
- Other non-system events missing a description: 69 (not listed).

### Watchlist proposals (self-healing)

6 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Robocall - Hold Failed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Flow Step Viewed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Flow Step Completed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Manual Office Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Robocall - Receipt", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Robocall - Hold Placed", product: win, family: win_voter_outreach, floor: null, owner: TBD}
```

## 2026-09-24

Basis: complete weeks before 2026-09-21. 593 events — active 328, retired 107, dormant 57, system 39, deprecating 35, instrumented_never_observed 16, orphaned_firing 9, code_unknown 2. 118 flagged (88 priority, 30 dormant tail).

### Registry vs semantic layer

**Case 3, the two disagree on scope**
- voter_outreach_scheduled.door_knocking_list_created fires Door Knocking - List Created, which 'win_activated_users' does not declare. Either the metric should count it, or the behavior overclaims.
- voter_outreach_scheduled.robocall_scheduled fires Robocall - Scheduled, which 'win_activated_users' does not declare. Either the metric should count it, or the behavior overclaims.

Triage: `/triage-instrumentation-gaps`, Queue C.

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=2167; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=855; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=589; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=302; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=107; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=10; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=8; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=509; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=163; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=151; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=122; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=72; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=64; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=40; last_seen 2026-09-22 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=24; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=7; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1000; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=523; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=366; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=142; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=110; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=82; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=68; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=67; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=52; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=26; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=15; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=14; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=8; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=6; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=1; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | dormant |  | 30d=0; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (30)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Started domain selection · Polls - Poll Question Optimized · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call CTA Viewed · AI Assistant - Response Failed · Person Profile Claim CTA Submitted · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Agenda Submission Failed · Contacts - Assistant Message Sent · Dashboard - Campaign Plan: Plan Shared · Campaign - Follow-On Blocked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: none
- escalated: none
- resolved: none
- still open: 118 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 463/538 (86%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created
- Other non-system events missing a description: 65 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Signup Goal Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Signup Goal Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-24

Basis: complete weeks before 2026-09-21. 593 events — active 328, retired 107, dormant 57, system 39, deprecating 35, instrumented_never_observed 16, orphaned_firing 9, code_unknown 2. 118 flagged (88 priority, 30 dormant tail).

### OKR tags the semantic layer does not back

- okr: tag on 'Briefing Assistant - Agenda Created' (Active Serve Users, People Served) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Dashboard - Candidate Dashboard Viewed' (Active Candidates) — the semantic layer has moved this instrument on; that event is now historical. Point the tag at Campaign Plan - Campaign Tracker Viewed, Viewed[path=/dashboard] instead.
- okr: tag on 'Door Knocking - List Created' (Activated Candidates, Outreach Intensity) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Candidate Pledge Completed' (Onboarding Completed (pledge)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Pledge Completed' (Onboarding Completed (pledge)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Registration Completed' (Onboarded) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding V2 - Pledge Completed' (Win Onboarding Completed) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding V2 - Welcome Completed' (Onboarded) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Banner: Click Get Pro' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Candidate Profile Submitted' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Filing Details Submitted' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Robocall - Scheduled' (Activated Candidates, Outreach Intensity) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'onboarding_complete' (Onboarding Completed (legacy)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'pro_upgrade_complete' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=2167; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=855; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=589; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=302; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=107; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=10; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=8; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=509; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=163; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=151; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=122; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=72; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=64; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=40; last_seen 2026-09-22 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=24; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=7; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1000; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=523; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=366; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=142; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=110; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=82; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=68; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=67; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=52; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=26; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=15; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=14; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=8; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=6; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=1; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | dormant |  | 30d=0; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (30)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Started domain selection · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Polls - Poll Question Optimized · Contacts - Assistant Message Sent · AI Assistant - Response Failed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Person Profile Claim CTA Submitted · Dashboard - Campaign Plan: Plan Shared · Click to Call Phone Submitted · Click to Call CTA Clicked · Campaign - Follow-On Blocked · Briefing Assistant - Agenda Submission Failed · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: none
- escalated: none
- resolved: none
- still open: 118 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 463/538 (86%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created
- Other non-system events missing a description: 65 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Signup Goal Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Signup Goal Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-23

Basis: complete weeks before 2026-09-21. 592 events — active 328, retired 107, dormant 57, system 39, deprecating 35, instrumented_never_observed 16, orphaned_firing 9, code_unknown 1. 118 flagged (88 priority, 30 dormant tail).

### OKR tags the semantic layer does not back

- okr: tag on 'Briefing Assistant - Agenda Created' (Active Serve Users, People Served) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Dashboard - Candidate Dashboard Viewed' (Active Candidates) — the semantic layer has moved this instrument on; that event is now historical. Point the tag at Campaign Plan - Campaign Tracker Viewed, Viewed[path=/dashboard] instead.
- okr: tag on 'Door Knocking - List Created' (Activated Candidates, Outreach Intensity) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Candidate Pledge Completed' (Onboarding Completed (pledge)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Pledge Completed' (Onboarding Completed (pledge)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding - Registration Completed' (Onboarded) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding V2 - Pledge Completed' (Win Onboarding Completed) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Onboarding V2 - Welcome Completed' (Onboarded) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Banner: Click Get Pro' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Candidate Profile Submitted' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Pro Upgrade - Filing Details Submitted' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'Robocall - Scheduled' (Activated Candidates, Outreach Intensity) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'onboarding_complete' (Onboarding Completed (legacy)) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.
- okr: tag on 'pro_upgrade_complete' (Pro Conversions) — no governed metric declares this event in anchored_on. Either the instrument moved and the semantic layer needs updating, or the tag is stale.

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=3849; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=943; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=663; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=330; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=119; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=13; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=11; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=538; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=166; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=154; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=123; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=73; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=66; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=40; last_seen 2026-09-22 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=25; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=7; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1095; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=583; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=414; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=146; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=126; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=91; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=74; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=71; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=53; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=28; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=18; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=17; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=10; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=6; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=2; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | dormant |  | 30d=0; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (30)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Candidate Website - Started · Click to Call CTA Viewed · Campaign - Follow-On Blocked · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Candidate Website - Started domain selection · AI Assistant - Response Failed · Polls - Poll Question Optimized · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · Contacts - Outreach Timeline Viewed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Dashboard - Campaign Plan: Plan Shared · Click to Call Phone Submitted · Click to Call CTA Clicked · Person Profile Claim CTA Submitted · Briefing Assistant - Agenda Submission Failed · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: none
- escalated: Outreach - Social Media: Complete
- resolved: Candidate Website - Continued, Navigation - Dashboard: Click Door Knocking, Navigation - Dashboard: Click Voter Data
- still open: 117 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 463/537 (86%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created
- Other non-system events missing a description: 64 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Signup Goal Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Signup Goal Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-21

Basis: complete weeks before 2026-09-21. 592 events — active 329, retired 107, dormant 58, system 39, deprecating 33, instrumented_never_observed 16, orphaned_firing 9, code_unknown 1. 121 flagged (90 priority, 31 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=4093; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=993; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=697; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=351; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=133; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=15; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=14; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=570; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=177; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=172; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=132; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=78; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=76; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=49; last_seen 2026-09-18 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=28; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=7; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1157; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=615; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=456; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=152; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=135; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=94; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=77; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=75; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=59; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Door Knocking | active |  | 30d=39; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=31; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=20; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=19; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=11; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=6; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | active |  | 30d=1; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up Changed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Follow Up List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1990 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Banner: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Membership Chip: Click | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click continue without Pro | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Pitch: Click join | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Intro: Click continue | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Pro Upgrade - Verification Submitted Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (31)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Continued · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · AI Assistant - Response Failed · Polls - Poll Question Optimized · Dashboard - Campaign Plan: Plan Shared · Person Profile Claim CTA Submitted · Briefing Assistant - Agenda Submission Failed · Campaign - Follow-On Blocked · Constituent Data - Note Added · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Constituent Data - Follow Up Changed, Constituent Data - Follow Up List Created, Person Profile Claim CTA Submitted, Pro Upgrade - Membership Banner Viewed, Pro Upgrade - Membership Banner: Click, Pro Upgrade - Membership Chip: Click, Pro Upgrade - Pitch Viewed, Pro Upgrade - Pitch: Click continue without Pro, Pro Upgrade - Pitch: Click join, Pro Upgrade - Verification Intro Viewed, Pro Upgrade - Verification Intro: Click continue, Pro Upgrade - Verification Submitted Viewed
- escalated: none
- resolved: Constituent Data - List Exported, Contacts - Assistant Chat Opened, Dashboard - Campaign Plan Viewed, Voter Data - Note Added
- still open: 109 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 463/537 (86%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created
- Other non-system events missing a description: 64 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Signup Goal Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Signup Goal Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-17

Basis: complete weeks before 2026-09-14. 575 events — active 321, retired 107, dormant 59, system 39, deprecating 32, orphaned_firing 9, instrumented_never_observed 5, code_unknown 3. 113 flagged (81 priority, 32 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=4551; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=1211; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=855; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=456; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=179; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=34; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=15; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=667; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=214; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=209; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=164; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=94; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=93; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=51; last_seen 2026-09-15 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=37; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=8; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1408; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=783; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=580; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=163; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=158; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Viewed | active |  | 30d=113; last_seen 2026-09-02; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=110; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=99; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=85; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=71; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=50; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Door Knocking | active |  | 30d=43; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=34; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=33; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=21; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=7; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=5; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | active |  | 30d=2; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | dormant | yes | 30d=0; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 4 anomaly drop, active | Voter Data - Note Added | active |  | 30d=238; week 2 vs base 59.0; last_seen 2026-09-14 |  |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Account - Pro Subscription Confirmed | dormant | yes | 30d=0; last_seen 2026-04-13; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (32)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Started domain selection · Candidate Website - Continued · Polls - Poll Question Optimized · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · AI Assistant - Response Failed · Campaign - Follow-On Blocked · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Agenda Submission Failed · Contacts - Assistant Message Sent · Constituent Data - List Exported · Constituent Data - Note Added · Contacts - Assistant Chat Opened · Briefing Assistant - Attachment Clicked · Dashboard - Campaign Plan: Plan Shared

### Changes since last run

- new: Polls - Poll Question Optimized
- escalated: Onboarding V2 - Community Events Displayed, Onboarding V2 - Community Events Results Received, Onboarding V2 - Media Displayed, Onboarding V2 - Media Requested, Onboarding V2 - Media Results Received, Onboarding V2 - Strategic Landscape Displayed, Onboarding V2 - Strategic Landscape Results Received
- resolved: Constituent Data - Contact Searched, Constituent Data - Contact Viewed
- still open: 105 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/531 (87%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Onboarding V2 - Signup Goal Completed · Onboarding V2 - Signup Goal Viewed · Pro Upgrade - Filing Details Submit Error · Robocall - Scheduled · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected · Voter Outreach - Phone Banking Call List Created
- Other non-system events missing a description: 59 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Signup Goal Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Signup Goal Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-14

Basis: complete weeks before 2026-09-14. 573 events — active 327, retired 107, dormant 53, system 39, deprecating 32, orphaned_firing 9, instrumented_never_observed 5, code_unknown 1. 114 flagged (80 priority, 34 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=4914; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Audience | active |  | 30d=1360; last_seen 2026-09-09; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Political Party | active |  | 30d=977; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Audience: Check Gender | active |  | 30d=511; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Schedule Text Campaign - Script: Click Generate a new script | active |  | 30d=202; last_seen 2026-09-08; call_sites=0 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Door Knocking: Complete | active |  | 30d=46; last_seen 2026-08-26; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Outreach - Phone Banking: Complete | active |  | 30d=18; last_seen 2026-08-28; call_sites=0; PR https://github.com/thegoodparty/omni/pull/743 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Content Builder | orphaned_firing |  | 30d=718; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Generate | orphaned_firing |  | 30d=273; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Content | orphaned_firing |  | 30d=232; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Select Template | orphaned_firing |  | 30d=215; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | ai_content_generation_start | orphaned_firing |  | 30d=135; last_seen 2026-09-13; PR https://github.com/thegoodparty/omni/pull/316 |  |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Close Additional Inputs | orphaned_firing |  | 30d=107; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=54; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder: Click Continue Questions | orphaned_firing |  | 30d=41; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Rename | orphaned_firing |  | 30d=17; last_seen 2026-09-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Content Builder - Editor: Click Copy | orphaned_firing |  | 30d=8; last_seen 2026-09-13 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Schedule Text Campaign: Next | active |  | 30d=1548; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Audience: Check Age | active |  | 30d=871; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Exit | active |  | 30d=663; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Add your own script | active |  | 30d=170; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Back | active |  | 30d=170; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Viewed | active | yes | 30d=124; last_seen 2026-09-02; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Submit added script | active |  | 30d=119; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Click Use a saved script | active |  | 30d=105; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Voter Outreach - Payment Started | active |  | 30d=89; last_seen 2026-09-08; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/946 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign - Script: Select Saved Script | active |  | 30d=76; last_seen 2026-09-09; call_sites=0 (removed 2026-09-08) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=53; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Door Knocking | active |  | 30d=44; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Started | active | yes | 30d=34; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Campaign Plan V2 - Community Events Generation Completed | active | yes | 30d=33; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1774 |  |
| 2 call site removed, name constant remains | Outreach - Action Clicked | active |  | 30d=27; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Task Status Updated | active |  | 30d=7; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=6; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Displayed | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Results Received | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Displayed | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Results Received | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Outreach - Social Media: Complete | active |  | 30d=2; last_seen 2026-08-23; call_sites=0 (removed 2026-09-08); PR https://github.com/thegoodparty/omni/pull/743 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Media Requested | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Results Received | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Displayed | active | yes | 30d=2; last_seen 2026-08-16; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Candidacy - Campaign Completed | active |  | 30d=1; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-20); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Downloaded | dormant | yes | 30d=0; last_seen 2026-08-11; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 2 call site removed, name constant remains | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; call_sites=0 (removed 2026-07-16); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 2 call site removed, name constant remains | Candidacy - Debrief Clicked | dormant |  | 30d=0; last_seen 2026-07-24; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/171 |  |
| 4 anomaly drop, active | Voter Data - Note Added | active |  | 30d=233; week 2 vs base 59.0; last_seen 2026-09-12 |  |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Dashboard - Campaign Plan: Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-13; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (34)** — code present, 0 fires/30d, not elevated: Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Contacts - Outreach Timeline Viewed · Candidate Website - Continued · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · Constituent Data - Contact Searched · Contacts - Assistant Chat Opened · Dashboard - Campaign Plan: Plan Shared · Click to Call CTA Viewed · AI Assistant - Response Failed · Constituent Data - Contact Viewed · Constituent Data - List Exported · Constituent Data - Note Added · Campaign - Follow-On Blocked · Briefing Assistant - Attachment Clicked · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: 39 (see flagged table)
- escalated: Onboarding V2 - Plan Downloaded
- resolved: Content Builder - Editor: Open Kebab Menu
- still open: 74 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/529 (87%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 61 (not listed).

### Watchlist proposals (self-healing)

12 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-10

Basis: complete weeks before 2026-09-07. 569 events — active 341, retired 107, dormant 52, system 39, deprecating 20, code_unknown 5, instrumented_never_observed 5. 76 flagged (39 priority, 37 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Viewed | active | yes | 30d=144; last_seen 2026-09-02; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=62; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Navigation - Dashboard: Click Door Knocking | active |  | 30d=49; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Task Status Updated | active |  | 30d=11; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=6; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=57; last_seen 2026-09-09 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=1; week 1 vs base 41.8; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; PR https://github.com/thegoodparty/omni/pull/171 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (37)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Polls - Expand Poll Recommendations Viewed · Candidate Website - Started domain selection · Candidate Website - Continued · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Candidacy - Debrief Clicked · Contacts - Outreach Timeline Viewed · AI Assistant - Response Failed · Constituent Data - List Exported · Click to Call CTA Viewed · Contacts - Assistant Chat Opened · Constituent Data - Contact Viewed · Constituent Data - Contact Searched · Dashboard - Campaign Plan: Plan Shared · Campaign - Follow-On Blocked · Contacts - Assistant Message Sent · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Open Kebab Menu · Click to Call Phone Submitted · Click to Call CTA Clicked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Polls - Expand Poll Recommendations Viewed
- escalated: none
- resolved: none
- still open: 75 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/525 (88%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 57 (not listed).

### Watchlist proposals (self-healing)

12 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-09

Basis: complete weeks before 2026-09-07. 567 events — active 342, retired 107, dormant 51, system 39, deprecating 20, instrumented_never_observed 5, code_unknown 3. 75 flagged (39 priority, 36 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Viewed | active | yes | 30d=149; last_seen 2026-09-02; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=65; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Navigation - Dashboard: Click Door Knocking | active |  | 30d=50; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Task Status Updated | active |  | 30d=11; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=6; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Week Navigated | active |  | 30d=3; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=58; last_seen 2026-09-08 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=1; week 1 vs base 44.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; PR https://github.com/thegoodparty/omni/pull/171 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (36)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Click to Call CTA Viewed · Candidate Website - Started · Profile - Running Against: Cancel Edit · Profile - Running Against: Click Delete · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Candidate Website - Continued · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Profile - Running Against: Cancel Add New · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · Contacts - Outreach Timeline Viewed · AI Assistant - Response Failed · Constituent Data - Contact Viewed · Constituent Data - Contact Searched · Contacts - Assistant Chat Opened · Campaign - Follow-On Blocked · Constituent Data - List Exported · Briefing Assistant - Agenda Submission Failed · Candidacy - Debrief Clicked · Content Builder - Editor: Open Kebab Menu · Dashboard - Campaign Plan: Plan Shared · Click to Call Phone Submitted · Click to Call CTA Clicked · Constituent Data - Note Added · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Profile - Running Against: Cancel Add New
- escalated: none
- resolved: Poll - Results Synthesis Complete
- still open: 74 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/523 (88%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 55 (not listed).

### Watchlist proposals (self-healing)

12 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Campaign Approved", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-07

Basis: complete weeks before 2026-09-07. 565 events — active 342, retired 107, dormant 51, system 39, deprecating 20, instrumented_never_observed 5, code_unknown 1. 75 flagged (40 priority, 35 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Viewed | active | yes | 30d=169; last_seen 2026-09-02; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Generation Completed | active | yes | 30d=73; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Navigation - Dashboard: Click Door Knocking | active |  | 30d=50; last_seen 2026-08-27; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/522 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Task Status Updated | active |  | 30d=12; last_seen 2026-09-01; call_sites=0 (removed 2026-09-01) |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=8; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01); PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 0 counter blind spot: 0 call sites but firing normally (fix the counter, not the event) | Dashboard - Campaign Plan Week Navigated | active |  | 30d=6; last_seen 2026-08-30; call_sites=0 (removed 2026-09-01) |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=59; last_seen 2026-09-04 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 2 call site removed, name constant remains | Dashboard - Campaign Plan Task CTA Clicked | dormant |  | 30d=0; last_seen 2026-07-29; call_sites=0 (removed 2026-09-01) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=1; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Campaign Manager Clicked | dormant | yes | 30d=0; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Community Issues - Ask AI Started | dormant | yes | 30d=0; last_seen 2026-08-05; PR https://github.com/thegoodparty/omni/pull/246 |  |
| 6 dormant (elevated) | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; PR https://github.com/thegoodparty/omni/pull/171 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (35)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Candidate Website - Started domain selection · Candidate Website - Continued · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Payment - Review and Pay Screen Viewed · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · AI Assistant - Response Completed · Contacts - Outreach Timeline Viewed · AI Assistant - Response Failed · Constituent Data - Contact Searched · Contacts - Assistant Chat Opened · Campaign - Follow-On Blocked · Constituent Data - Contact Viewed · Constituent Data - List Exported · Constituent Data - Note Added · Candidacy - Debrief Clicked · Briefing Assistant - Agenda Submission Failed · Dashboard - Campaign Plan: Plan Shared · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Community Issues - Ask AI Started, Constituent Data - Contact Searched, Constituent Data - Contact Viewed, Dashboard - Campaign Plan Generation Completed, Dashboard - Campaign Plan View Mode Toggled, Dashboard - Campaign Plan Viewed, Dashboard - Campaign Plan Week Navigated, Navigation - Dashboard: Click Door Knocking
- escalated: Onboarding V2 - Campaign Manager Clicked
- resolved: Profile - Running Against: Click Edit, Profile - Running Against: Submit Edit
- still open: 66 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/521 (89%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 53 (not listed).

### Watchlist proposals (self-healing)

11 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Recommended List Accepted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-09-03

Basis: complete weeks before 2026-08-31. 563 events — active 340, retired 107, dormant 49, system 39, deprecating 20, instrumented_never_observed 5, code_unknown 3. 69 flagged (33 priority, 36 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=62; last_seen 2026-08-31 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=1; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=1; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Dashboard - Campaign Task Status Updated | active |  | 30d=17; week 1 vs base 39.5; last_seen 2026-09-01 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; PR https://github.com/thegoodparty/omni/pull/171 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (36)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Candidate Website - Started · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Dashboard - Campaign Plan Task CTA Clicked · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Profile - Running Against: Submit Edit · Contacts - Outreach Timeline Viewed · Candidate Website - Started domain selection · Candidate Website - Continued · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Assistant Message Sent · AI Assistant - Response Failed · Contacts - Assistant Chat Opened · Dashboard - Campaign Plan: Plan Shared · Click to Call CTA Viewed · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Agenda Submission Failed · Campaign - Follow-On Blocked · Constituent Data - List Exported · Constituent Data - Note Added · Candidacy - Debrief Clicked · Briefing Assistant - Attachment Clicked

### Changes since last run

- new: Briefing Assistant - Attachment Clicked
- escalated: none
- resolved: Briefing Assistant - Sources Expanded
- still open: 68 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/519 (89%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 51 (not listed).

### Watchlist proposals (self-healing)

10 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-31

Basis: complete weeks before 2026-08-31. 561 events — active 340, retired 107, dormant 49, system 39, deprecating 20, instrumented_never_observed 5, code_unknown 1. 69 flagged (33 priority, 36 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=68; last_seen 2026-08-29 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=3; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=1; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Dashboard - Campaign Task Status Updated | active |  | 30d=11; week 1 vs base 39.5; last_seen 2026-08-19 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding V2 - Strategic Landscape Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Community Events Requested | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Poll - Results Synthesis Complete | dormant | yes | 30d=0; last_seen 2026-07-30; PR https://github.com/thegoodparty/omni/pull/636 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Onboarding V2 - Plan Shared | dormant | yes | 30d=0; last_seen 2026-07-28; PR https://github.com/thegoodparty/omni/pull/171 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (36)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Dashboard - Campaign Plan Task CTA Clicked · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · AI Assistant - Response Completed · Profile - Running Against: Submit Edit · Candidate Website - Continued · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Contacts - Outreach Timeline Viewed · Dashboard - Campaign Plan: Plan Shared · Briefing Assistant - Sources Expanded · Click to Call Phone Submitted · AI Assistant - Response Failed · Click to Call CTA Clicked · Campaign - Follow-On Blocked · Contacts - Assistant Message Sent · Contacts - Assistant Chat Opened · Constituent Data - List Exported · Constituent Data - Note Added · Briefing Assistant - Agenda Submission Failed · Candidacy - Debrief Clicked

### Changes since last run

- new: AI Assistant - Response Completed, Candidate Website - Continued, Constituent Data - List Exported, Constituent Data - Note Added, Contacts - Assistant Chat Opened, Contacts - Assistant Message Sent, Contacts - Outreach Timeline Viewed, Dashboard - Campaign Plan Task CTA Clicked, Onboarding V2 - Community Events Requested, Onboarding V2 - Plan Shared, Onboarding V2 - Strategic Landscape Requested, Poll - Results Synthesis Complete
- escalated: none
- resolved: Briefing Assistant - Download Clicked, Content Builder - Editor: Submit Translate, Payment - Completed, Serve Onboarding - Add Image Viewed, Serve Onboarding - BR Suggestion Changed, Serve Onboarding - Poll Preview Viewed
- still open: 57 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/517 (89%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 49 (not listed).

### Watchlist proposals (self-healing)

10 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - Phone Banking Call Sheet Downloaded", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - Phone Banking Call List Created", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-27

Basis: complete weeks before 2026-08-24. 555 events — active 339, retired 105, dormant 43, system 39, deprecating 22, instrumented_never_observed 5, code_unknown 2. 63 flagged (32 priority, 31 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=62; last_seen 2026-08-26 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=26; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=24; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Dashboard - Campaign Task Status Updated | active |  | 30d=66; week 1 vs base 39.5; last_seen 2026-08-19 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - BR Suggestion Changed | dormant | yes | 30d=0; last_seen 2026-07-22; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (31)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Candidate Website - Edited · Account - Pro Subscription Confirmed · Payment - Completed · Candidate Website - Started · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Content Builder - Editor: Submit Translate · AI Assistant - Response Failed · Dashboard - Campaign Plan: Plan Shared · Briefing Assistant - Sources Expanded · Briefing Assistant - Download Clicked · Campaign - Follow-On Blocked · Candidacy - Debrief Clicked · Content Builder - Editor: Open Kebab Menu · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: AI Assistant - Response Failed, Dashboard - Campaign Plan: Plan Shared
- escalated: none
- resolved: 22 (see flagged table)
- still open: 61 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 462/511 (90%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Door Knocking - List Created · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 43 (not listed).

### Watchlist proposals (self-healing)

8 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Data - Activity List Created", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Polls - Constituent Data Unavailable Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Status Changed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Note Added", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Viewed", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Contact Searched", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Voter Data - Send Outreach Clicked", product: win, family: win_voter_data, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-24

Basis: complete weeks before 2026-08-24. 554 events — active 339, retired 92, dormant 61, system 39, deprecating 15, instrumented_never_observed 7, code_unknown 1. 83 flagged (34 priority, 49 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=61; last_seen 2026-08-23 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=56; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=45; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Dashboard - Campaign Task Status Updated | active |  | 30d=95; week 1 vs base 39.5; last_seen 2026-08-19 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Viewed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Onboarding V2 - Voter Insights Completed | dormant | yes | 30d=0; last_seen 2026-07-21; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - BR Suggestion Changed | dormant | yes | 30d=0; last_seen 2026-07-22; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Polls - Constituent Data Unavailable Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1278 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (49)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Unpublished · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Candidate Website - Edited · Voter Data - File Detail: Click Back · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Payment - Completed · Candidate Website - Started · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click Download CSV · Voter Data - File Detail: Click View Audience Filters · Voter Data - Custom Voter File: Select Channel · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Custom Voter File: Select Purpose · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · Voter Data - Custom Voter File: Click Create · Profile - Running Against: Submit Edit · Voter Data - File Detail - Recommended Partners: Click Read More · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Voter Data: Click Detail View · Voter Data: Click Create Custom Voter File · Polls - Expand Poll Review Viewed · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Voter Data - Custom Voter File: Exit modal · Candidate Website - Purchased domain · Payment - Review and Pay Screen Viewed · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Content Builder - Editor: Submit Translate · Click to Call CTA Viewed · Briefing Assistant - Sources Expanded · Briefing Assistant - Download Clicked · Campaign - Follow-On Blocked · Candidacy - Debrief Clicked · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Open Kebab Menu · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Briefing Assistant - Sources Expanded, Campaign - Follow-On Blocked, Candidacy - Debrief Clicked, Candidate Website - Started, Dashboard - Campaign Task Status Updated, Onboarding V2 - Voter Insights Completed, Onboarding V2 - Voter Insights Viewed, Payment - Completed, Payment - Review and Pay Screen Viewed, Polls - Expand Poll Recommendations Completed, Polls - Expand Poll Review Viewed, Serve Onboarding - BR Suggestion Changed
- escalated: none
- resolved: Community Issues - Initial Issues Generated, Contacts - Segment Created, Dashboard - Campaign Plan View Mode Toggled, schedule_campaign_image_too_large
- still open: 71 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 460/508 (91%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 43 (not listed).

### Watchlist proposals (self-healing)

2 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Campaign Plan - Campaign Tracker Viewed", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-20

Basis: complete weeks before 2026-08-17. 547 events — active 342, retired 92, dormant 51, system 39, deprecating 15, instrumented_never_observed 7, code_unknown 1. 75 flagged (33 priority, 42 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=59; last_seen 2026-08-19 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | dormant |  | 30d=0; week 1 vs base 29.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=116; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=83; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Contacts - Segment Created | active |  | 30d=120; week 1 vs base 41.0; last_seen 2026-08-18; PR https://github.com/thegoodparty/omni/pull/958 |  |
| 4 anomaly drop, active | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=75; week 1 vs base 29.2; last_seen 2026-08-16; PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=24; week 1 vs base 70.5; last_seen 2026-08-17; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Polls - Constituent Data Unavailable Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (42)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Unpublished · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Candidate Website - Edited · Voter Data - File Detail: Click Back · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click Download CSV · Voter Data - File Detail: Click View Audience Filters · Voter Data - Custom Voter File: Select Channel · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Custom Voter File: Select Purpose · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Voter Data - Custom Voter File: Click Create · Profile - Running Against: Submit Edit · Voter Data - File Detail - Recommended Partners: Click Read More · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Voter Data: Click Detail View · Voter Data: Click Create Custom Voter File · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Voter Data - Custom Voter File: Exit modal · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Briefing Assistant - Download Clicked · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Submit Translate · Content Builder - Editor: Open Kebab Menu · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Briefing Assistant - Download Clicked, Content Builder - Editor: Submit Translate, Polls - Constituent Data Unavailable Viewed
- escalated: Navigation - Dashboard: Click Voter Data, Voter Data: Click Detail View
- resolved: Dashboard - Campaign Plan Viewed
- still open: 70 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 460/501 (92%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 36 (not listed).

### Watchlist proposals (self-healing)

1 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-17

Basis: complete weeks before 2026-08-17. 546 events — active 346, retired 87, dormant 47, system 39, deprecating 20, instrumented_never_observed 6, code_unknown 1. 73 flagged (34 priority, 39 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=57; last_seen 2026-08-16 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=1; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=139; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Plan Downloaded | active | yes | 30d=102; week 1 vs base 46.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Dashboard - Campaign Plan Viewed | active |  | 30d=2113; week 32 vs base 676.5; last_seen 2026-08-16 |  |
| 4 anomaly drop, active | Contacts - Segment Created | active |  | 30d=136; week 1 vs base 41.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/958 |  |
| 4 anomaly drop, active | Dashboard - Campaign Plan View Mode Toggled | active |  | 30d=96; week 1 vs base 29.2; last_seen 2026-08-16; PR https://github.com/thegoodparty/omni/pull/1720 |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=26; week 1 vs base 70.5; last_seen 2026-08-14; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=1; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | retired |  | 30d=0; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (39)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Voter Data - File Detail: Click Back · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Voter Data - Need Help: Submit · Profile - Running Against: Click Delete · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click Download CSV · Voter Data - Custom Voter File: Select Channel · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Custom Voter File: Select Purpose · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Voter Data - Custom Voter File: Click Create · Profile - Running Against: Submit Edit · Voter Data - File Detail - Recommended Partners: Click Read More · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Voter Data: Click Create Custom Voter File · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Voter Data - Custom Voter File: Exit modal · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call CTA Viewed · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Community Issues - Initial Issues Generated, Contacts - Segment Created, Dashboard - Campaign Plan View Mode Toggled, Dashboard - Campaign Plan Viewed, Onboarding V2 - Plan Downloaded
- escalated: Community Issues - High Priority Trending Issue Created
- resolved: Onboarding V2 - Community Events Displayed, Onboarding V2 - Community Events Results Received, Onboarding V2 - Media Displayed, Onboarding V2 - Media Requested, Onboarding V2 - Media Results Received, Onboarding V2 - Strategic Landscape Displayed, Onboarding V2 - Strategic Landscape Results Received
- still open: 67 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 460/501 (92%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 36 (not listed).

### Watchlist proposals (self-healing)

1 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-13

Basis: complete weeks before 2026-08-10. 546 events — active 345, retired 85, dormant 47, system 39, deprecating 22, instrumented_never_observed 6, code_unknown 2. 75 flagged (36 priority, 39 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=52; last_seen 2026-08-10 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=1; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Requested | active | yes | 30d=343; week 2 vs base 113.5; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Displayed | active | yes | 30d=318; week 2 vs base 105.5; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Results Received | active | yes | 30d=317; week 2 vs base 105.2; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Community Events Displayed | active | yes | 30d=299; week 2 vs base 98.5; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Community Events Results Received | active | yes | 30d=299; week 2 vs base 98.5; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Strategic Landscape Results Received | active | yes | 30d=264; week 2 vs base 87.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Strategic Landscape Displayed | active | yes | 30d=264; week 2 vs base 87.0; last_seen 2026-08-11; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=178; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=1; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=5; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | retired |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | retired | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | retired |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (39)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Voter Data - File Detail: Click Back · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Profile - Running Against: Click Delete · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click Download CSV · Voter Data - Custom Voter File: Select Channel · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Custom Voter File: Select Purpose · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Voter Data - Custom Voter File: Click Create · Profile - Running Against: Submit Edit · Voter Data - File Detail - Recommended Partners: Click Read More · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Voter Data: Click Create Custom Voter File · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Voter Data - Custom Voter File: Exit modal · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Open Kebab Menu

### Changes since last run

- new: none
- escalated: Dashboard - Campaign Plan: Community Events Displayed, Dashboard - Campaign Plan: Community Events Requested, Dashboard - Campaign Plan: Community Events Results Received, Onboarding V2 - Resources Completed, Onboarding V2 - Resources Viewed, Profile - Policy Priorities: Click Save, Profile - Why Running: Click Save
- resolved: Person Profile Claim CTA Submitted
- still open: 68 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 460/501 (92%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 36 (not listed).

### Watchlist proposals (self-healing)

1 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-11

Basis: complete weeks before 2026-08-10. 545 events — active 344, deprecating 84, dormant 47, system 39, retired 23, instrumented_never_observed 7, code_unknown 1. 76 flagged (37 priority, 39 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=52; last_seen 2026-08-10 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=1; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Requested | active | yes | 30d=365; week 2 vs base 113.5; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Displayed | active | yes | 30d=339; week 2 vs base 105.5; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Media Results Received | active | yes | 30d=338; week 2 vs base 105.2; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Community Events Results Received | active | yes | 30d=317; week 2 vs base 98.5; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Community Events Displayed | active | yes | 30d=317; week 2 vs base 98.5; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Strategic Landscape Results Received | active | yes | 30d=280; week 2 vs base 87.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Strategic Landscape Displayed | active | yes | 30d=280; week 2 vs base 87.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 3 anomaly drop, active (elevated) | Onboarding V2 - Campaign Manager Clicked | active | yes | 30d=197; week 3 vs base 62.0; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=1; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=5; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=0; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Person Profile Claim CTA Submitted | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (39)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Navigation - Dashboard: Click Community · Voter Data - File Detail - Recommended Partners: Click Read More · Pro Upgrade - Committee Check Page: Click Upload · Candidate Website - Unpublished · Voter Data - File Detail - Learn & Take Action: Click Schedule · Voter Data: Click Need Help · Profile - Running Against: Click Delete · Voter Data - Custom Voter File: Select Channel · schedule_campaign_image_too_large · Candidate Website - Selected domain · Voter Data - Custom Voter File: Exit modal · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Voter Data - Custom Voter File - Audience: Click Back · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Candidate Website - Edited · Voter Data - Need Help: Submit · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Need Help: Exit modal · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Profile - Top Issues: Cancel Edit · Account - Password Reset Requested · Voter Data - File Detail: Click Back · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click Download CSV · Voter Data - Custom Voter File: Select Purpose · Voter Data - Custom Voter File: Click Create · Voter Data: Click Create Custom Voter File · Voter Data - Need Help: Select Voter File type · Click to Call CTA Viewed · Content Builder - Editor: Open Kebab Menu · Briefing Assistant - Agenda Submission Failed · Click to Call CTA Clicked · Click to Call Phone Submitted

### Changes since last run

- new: Onboarding V2 - Campaign Manager Clicked, Onboarding V2 - Community Events Displayed, Onboarding V2 - Community Events Results Received, Onboarding V2 - Media Displayed, Onboarding V2 - Media Requested, Onboarding V2 - Media Results Received, Onboarding V2 - Strategic Landscape Displayed, Onboarding V2 - Strategic Landscape Results Received, Person Profile Claim CTA Submitted, Profile - Running Against: Click Delete, Voter Data - Custom Voter File: Exit modal, Voter Data - File Detail - Recommended Partners: Click Read More, Voter Data - File Detail: Click Back, Voter Data - File Detail: Click Download CSV, Voter Data: Click Create Custom Voter File
- escalated: none
- resolved: Community Issues - Initial Issues Generated, Ordinances - Authority Completed, Ordinances - Authority Viewed, Ordinances - Clarify Completed, Ordinances - Current Law Completed, Ordinances - Current Law Viewed, Ordinances - Draft Creation Completed, Ordinances - Draft Creation Viewed, Ordinances - How Others Solved It Completed, Ordinances - How Others Solved It Viewed
- still open: 61 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 460/499 (92%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Community Issues - Ask AI Started · Pro Upgrade - Filing Details Submit Error · Voter Outreach - 10DLC Compliance Candidate Profile Submitted · Voter Outreach - 10DLC Compliance PIN Sent · Voter Outreach - 10DLC Compliance Rejected
- Other non-system events missing a description: 34 (not listed).

### Watchlist proposals (self-healing)

1 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```

## 2026-08-06

Basis: complete weeks before 2026-08-03. 541 events — active 337, deprecating 84, dormant 41, system 39, retired 23, instrumented_never_observed 15, code_unknown 2. 71 flagged (38 priority, 33 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=47; last_seen 2026-08-05 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=10; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=285; week 3 vs base 70.8; last_seen 2026-08-04; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=6; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=2; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=2; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Authority Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Authority Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (33)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Voter Data - Custom Voter File: Click Next · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - Custom Voter File: Select Channel · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Voter Data - Custom Voter File: Select Purpose · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Voter Data - Custom Voter File: Click Create · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Open Kebab Menu

### Changes since last run

- new: Voter Data - Custom Voter File: Click Create, Voter Data - Custom Voter File: Click Next, Voter Data - Custom Voter File: Select Channel, Voter Data - Custom Voter File: Select Purpose
- escalated: none
- resolved: Ordinances - Draft Details Downloaded
- still open: 67 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 458/487 (94%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 28 (not listed).

### Watchlist proposals (self-healing)

112 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Briefing Assistant - Attachment Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner: Click Start", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Onboarding Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Rejected", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
```
(97 more — see the JSON report.)

## 2026-08-05

Basis: complete weeks before 2026-08-03. 541 events — active 340, deprecating 84, system 39, dormant 37, retired 23, instrumented_never_observed 16, code_unknown 2. 68 flagged (39 priority, 29 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=42; last_seen 2026-08-04 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=11; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=283; week 3 vs base 70.8; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=6; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=4; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=3; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Authority Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Authority Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Downloaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (29)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: none
- escalated: none
- resolved: none
- still open: 68 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 458/486 (94%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 27 (not listed).

### Watchlist proposals (self-healing)

112 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Briefing Assistant - Attachment Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner: Click Start", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Onboarding Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Rejected", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
```
(97 more — see the JSON report.)

## 2026-08-05

Basis: complete weeks before 2026-08-03. 541 events — active 340, deprecating 84, system 39, dormant 37, retired 23, instrumented_never_observed 16, code_unknown 2. 68 flagged (39 priority, 29 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=42; last_seen 2026-08-04 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=11; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=283; week 3 vs base 70.8; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=6; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=4; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=3; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Authority Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Authority Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Downloaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (29)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Unpublished · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Content Builder - Editor: Open Kebab Menu · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: none
- escalated: none
- resolved: Ordinances - Draft Details Status Updated
- still open: 68 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 458/486 (94%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 27 (not listed).

### Watchlist proposals (self-healing)

112 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Briefing Assistant - Attachment Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner: Click Start", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Onboarding Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Rejected", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
```
(97 more — see the JSON report.)

## 2026-08-03

Basis: complete weeks before 2026-08-03. 540 events — active 339, deprecating 84, system 39, dormant 37, retired 23, instrumented_never_observed 17, code_unknown 1. 69 flagged (40 priority, 29 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=36; last_seen 2026-08-02 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=11; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Community Issues - Initial Issues Generated | active |  | 30d=286; week 3 vs base 70.8; last_seen 2026-07-29; PR https://github.com/thegoodparty/omni/pull/437 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=6; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=5; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=4; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Ordinances - Authority Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Authority Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Downloaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Status Updated | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (29)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Edited · Voter Data - File Detail - Learn & Take Action: Click Write Script · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail: Click View Audience Filters · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Voter Data - File Detail: Click Custom File Info Icon · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Briefing Assistant - Agenda Submission Failed · Content Builder - Editor: Open Kebab Menu · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Candidate Website - Edited, Community Issues - Initial Issues Generated, Voter Data - File Detail - Learn & Take Action: Click Write Script, Voter Data - File Detail: Click View Audience Filters
- escalated: Voter Data - File Detail: Click Custom File Info Icon
- resolved: Candidate Website - Continued, Dictation - Failed, Dictation - Started, Ordinances - Clarify Viewed, Ordinances - Draft Details Viewed
- still open: 64 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 458/484 (95%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 25 (not listed).

### Watchlist proposals (self-healing)

111 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Pro Upgrade - Texting Setup Banner: Click Start", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Texting Setup Banner Viewed", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Onboarding Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Rejected", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
```
(96 more — see the JSON report.)

## 2026-07-30

Basis: complete weeks before 2026-07-27. 538 events — active 336, deprecating 84, system 39, dormant 34, retired 23, instrumented_never_observed 21, code_unknown 1. 70 flagged (44 priority, 26 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=30; last_seen 2026-07-29 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=19; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=15; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=1; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=9; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=9; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=0; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Dictation - Failed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1056 |  |
| 7 instrumented, never observed | Dictation - Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1056 |  |
| 7 instrumented, never observed | Ordinances - Authority Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Authority Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Clarify Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Current Law Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Creation Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Deleted | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Downloaded | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Status Updated | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - Draft Details Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Completed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Ordinances - How Others Solved It Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/1039 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (26)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Candidate Website - Unpublished · Voter Data - Custom Voter File - Audience: Click Back · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · schedule_campaign_image_too_large · Profile - Running Against: Submit Edit · Candidate Website - Started domain selection · Candidate Website - Continued · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · Content Builder - Editor: Open Kebab Menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Briefing Assistant - Agenda Submission Failed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: 16 (see flagged table)
- escalated: none
- resolved: AI Assistant - Chat History: Click delete, AI Assistant - Chat History: Click menu, AI Assistant - Chat: Click thumbs down, Briefing Assistant - Dictation Started, Constituent Data - Contact Searched, Constituent Data - Contact Viewed, Constituent Data - Note Added, Voter Outreach - 10DLC Compliance Rejected
- still open: 54 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 454/478 (95%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 23 (not listed).

### Watchlist proposals (self-healing)

109 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Onboarding V2 - Onboarding Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Why Are You Running Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What's Your Background Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - What Issues Do You Want To Solve Completed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Rejected", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
```
(94 more — see the JSON report.)

## 2026-07-27

Basis: complete weeks before 2026-07-27. 515 events — active 336, deprecating 69, system 39, dormant 38, retired 23, instrumented_never_observed 9, code_unknown 1. 62 flagged (32 priority, 30 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=25; last_seen 2026-07-25 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Voter Data | active |  | 30d=19; week 1 vs base 41.5; last_seen 2026-07-18; call_sites=0 (removed 2026-07-20) |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=15; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=1; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=14; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=12; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=6; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=1; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=1; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=1; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | retired | yes | 30d=0; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - Add Image Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Preview Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Serve Onboarding - Success Page Viewed | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1098 |  |
| 6 dormant (elevated) | Serve Onboarding - Poll Image Uploaded | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Sent | dormant | yes | 30d=0; last_seen 2026-06-26; PR https://github.com/thegoodparty/omni/pull/1022 |  |
| 6 dormant (elevated) | Serve Onboarding - Party Designation Blocked | dormant | yes | 30d=0; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/254 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Note Added | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Voter Outreach - 10DLC Compliance Rejected | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/974 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (30)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Voter Data - Custom Voter File - Audience: Click Back · Candidate Website - Unpublished · Account - Pro Subscription Confirmed · Voter Data - File Detail - Learn & Take Action: Click Schedule · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Voter Data: Click Need Help · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Voter Data - Need Help: Exit modal · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · Profile - Running Against: Submit Edit · Candidate Website - Continued · Candidate Website - Started domain selection · Candidate Website - Selected domain · Voter Data - Need Help: Select Voter File type · Candidate Website - Purchased domain · AI Assistant - Chat: Click thumbs down · Content Builder - Editor: Open Kebab Menu · AI Assistant - Chat History: Click menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call Phone Submitted · Click to Call CTA Clicked · Briefing Assistant - Dictation Started · Briefing Assistant - Agenda Submission Failed

### Changes since last run

- new: 17 (see flagged table)
- escalated: Serve Onboarding - Magic Link Activated, Serve Onboarding - Magic Link Sent, Win Onboarding - Magic Link Sent
- resolved: 19 (see flagged table)
- still open: 42 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 443/467 (95%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Onboarding V2 - Campaign Story Skipped · Onboarding V2 - Campaign Story Viewed · Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 21 (not listed).

### Watchlist proposals (self-healing)

104 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Campaign Story Viewed", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding V2 - Campaign Story Skipped", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Filing Details Submit Error", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Community Issues - Ask AI Started", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Prioritize Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Run Poll Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
```
(89 more — see the JSON report.)

## 2026-07-23

Basis: complete weeks before 2026-07-20. 513 events — active 337, deprecating 67, system 39, dormant 26, instrumented_never_observed 23, retired 20, code_unknown 1. 64 flagged (40 priority, 24 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=15; last_seen 2026-07-22 | declared not-in-use but still firing |
| 4 anomaly drop, active | Navigation - Dashboard: Click Voter Data | active |  | 30d=69; week 1 vs base 41.5; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=60; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=2; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=70; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=65; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=53; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=53; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=28; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=15; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | deprecating | yes | 30d=14; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | deprecating | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | deprecating | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - List Exported | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Note Added | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - Assistant Chat Opened | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - Assistant Message Sent | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Conditions Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Conditions Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Method Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Method Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Name Completed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Contacts - List Wizard Name Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Voter Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Note Added | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Send Outreach Clicked | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - 10DLC Compliance Rejected | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/974 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (24)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Account - Pro Subscription Confirmed · Settings - Delete Account: Cancel Delete · Pro user can not download voter file page · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Navigation - Dashboard: Click Community · Download Voter File Failure · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · Polls - Poll Preview Completed · Profile - Running Against: Submit Edit · Payment - Schedule and Pay Viewed · Voter Data - Need Help: Select Voter File type · AI Assistant - Chat: Click thumbs down · Content Builder - Editor: Open Kebab Menu · AI Assistant - Chat History: Click menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Contacts - Assistant Chat Opened, Contacts - Assistant Message Sent, Contacts - List Wizard Conditions Completed, Contacts - List Wizard Conditions Viewed, Contacts - List Wizard Method Completed, Contacts - List Wizard Method Viewed, Contacts - List Wizard Name Completed, Contacts - List Wizard Name Viewed, Pro user can not download voter file page, Voter Data - Need Help: Select Voter File type, Voter Data - Send Outreach Clicked, Voter Outreach - 10DLC Compliance Rejected
- escalated: none
- resolved: Payment - Completed, Payment - Review and Pay Screen Viewed, Polls - Expand Poll Recommendations Completed, Polls - Expand Poll Recommendations Viewed, Polls - Expand Poll Review Viewed, Settings - Delete Account: Click Delete, Settings - Delete Account: Submit Delete, Sign Up: Click Login, Voter Data - List Created, Voter Data - List Exported, Voter Outreach - 10DLC Compliance PIN Resent, [Experiment] Exposure
- still open: 52 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 430/451 (95%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 20 (not listed).

### Watchlist proposals (self-healing)

105 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - 10DLC Compliance PIN Resent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Filing Details Submit Error", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Community Issues - Ask AI Started", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Prioritize Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Run Poll Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - List Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Issue Detail Viewed", product: serve, family: serve, floor: null, owner: TBD}
```
(90 more — see the JSON report.)

## 2026-07-20

Basis: complete weeks before 2026-07-20. 503 events — active 328, deprecating 67, system 39, dormant 32, retired 20, instrumented_never_observed 16, code_unknown 1. 64 flagged (35 priority, 29 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=9; last_seen 2026-07-18 | declared not-in-use but still firing |
| 4 anomaly drop, active | [Experiment] Exposure | active |  | 30d=172895; week 2354 vs base 54012.5; last_seen 2026-07-19 |  |
| 4 anomaly drop, active | Navigation - Dashboard: Click Voter Data | active |  | 30d=90; week 1 vs base 41.5; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data: Click Detail View | active |  | 30d=78; week 1 vs base 35.0; last_seen 2026-07-18 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=6; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=92; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=80; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=80; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Community Issues - High Priority Trending Issue Created | deprecating |  | 30d=70; last_seen 2026-07-14; PR https://github.com/thegoodparty/omni/pull/437 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=30; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | deprecating | yes | 30d=16; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=15; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | deprecating | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | deprecating | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Serve Onboarding - SMS Poll Creation Failed | dormant | yes | 30d=0; last_seen 2026-06-17; PR https://github.com/thegoodparty/omni/pull/1374 |  |
| 6 dormant (elevated) | Sign Up: Click Login | dormant | yes | 30d=0; last_seen 2026-04-20 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Constituent Data - List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - List Exported | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Constituent Data - Note Added | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Activity List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Voter Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Contact Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - List Created | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Voter Data - List Exported | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/852 |  |
| 7 instrumented, never observed | Voter Data - Note Added | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Outreach - 10DLC Compliance PIN Resent | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/854 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (29)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Account - Pro Subscription Confirmed · Settings - Delete Account: Cancel Delete · Payment - Completed · Settings - Delete Account: Submit Delete · Voter Data - Need Help: Submit · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Settings - Delete Account: Click Delete · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Download Voter File Failure · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · Polls - Poll Preview Completed · Profile - Running Against: Submit Edit · Polls - Expand Poll Recommendations Viewed · Payment - Schedule and Pay Viewed · Polls - Expand Poll Review Viewed · AI Assistant - Chat: Click thumbs down · Payment - Review and Pay Screen Viewed · AI Assistant - Chat History: Click menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Pro Upgrade - Committee Check Page: Click Upload · Click to Call CTA Viewed · Click to Call Phone Submitted · Click to Call CTA Clicked · Content Builder - Editor: Open Kebab Menu

### Changes since last run

- new: 21 (see flagged table)
- escalated: none
- resolved: none
- still open: 43 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 428/448 (96%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 19 (not listed).

### Watchlist proposals (self-healing)

106 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Filing Details Submit Error", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Community Issues - Ask AI Started", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Prioritize Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Run Poll Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - List Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Issue Detail Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
```
(91 more — see the JSON report.)

## 2026-07-17

Basis: complete weeks before 2026-07-13. 492 events — active 327, deprecating 69, system 39, dormant 25, retired 20, code_unknown 7, instrumented_never_observed 5. 43 flagged (19 priority, 24 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=4; last_seen 2026-07-16 | declared not-in-use but still firing |
| 4 anomaly drop, active | [Experiment] Exposure | active |  | 30d=207435; week 2245 vs base 64828.0; last_seen 2026-07-16 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=7; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Requested | deprecating |  | 30d=135; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Displayed | deprecating |  | 30d=123; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Dashboard - Campaign Plan: Community Events Results Received | deprecating |  | 30d=123; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Why Running: Click Save | deprecating |  | 30d=36; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Activated | deprecating | yes | 30d=17; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Profile - Policy Priorities: Click Save | deprecating |  | 30d=15; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 | declared in-use but code removed + quiet |
| 5 intent divergence | Serve Onboarding - Magic Link Sent | deprecating | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 | declared in-use but code removed + quiet |
| 5 intent divergence | Win Onboarding - Magic Link Sent | deprecating | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Constituent Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Voter Data - Contact Searched | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (24)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Account - Pro Subscription Confirmed · Voter Data - Need Help: Submit · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Download Voter File Failure · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · Polls - Poll Preview Completed · Profile - Running Against: Submit Edit · Payment - Schedule and Pay Viewed · AI Assistant - Chat: Click thumbs down · Content Builder - Editor: Open Kebab Menu · AI Assistant - Chat History: Click menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Payment - Completed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Click to Call CTA Viewed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: Constituent Data - Contact Searched, Voter Data - Contact Searched
- escalated: Dashboard - Campaign Plan: Community Events Displayed, Dashboard - Campaign Plan: Community Events Requested, Dashboard - Campaign Plan: Community Events Results Received, Profile - Policy Priorities: Click Save, Profile - Why Running: Click Save, Serve Onboarding - Magic Link Activated, Serve Onboarding - Magic Link Sent, Win Onboarding - Magic Link Sent
- resolved: Account - Pro Subscription Canceled, Briefing Assistant - Dispatch Skipped, Navigation - Dashboard: Click Website, Navigation Top - Avatar Dropdown: Click Settings, Onboarding V2 - New Campaign Context Viewed, Pro Upgrade - Committee Check Page: Click back, Pro Upgrade - Committee Check Page: Click next, Pro Upgrade - Committee Check Page: Hover "Upload" help, Pro Upgrade - Service Agreement Page: Click finish, Pro Upgrade - Splash Page: Click upgrade, Pro Upgrade - Splash Page: Exit, Pro Upgrade: Click Go to Stripe, Pro Upgrade: Confirm office, Settings - Account Settings: Click Send Email, Settings - Personal Info: Click Save
- still open: 33 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 428/448 (96%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 19 (not listed).

### Watchlist proposals (self-healing)

108 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Community Issues - Trending Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Briefing Assistant - Dispatch Skipped", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Filing Details Submit Error", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Community Issues - Ask AI Started", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issue Priority Changed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Prioritize Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Run Poll Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - List Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Issue Detail Viewed", product: serve, family: serve, floor: null, owner: TBD}
```
(93 more — see the JSON report.)

## 2026-07-16

Basis: complete weeks before 2026-07-13. 488 events — active 326, deprecating 47, system 39, dormant 25, orphaned_firing 22, retired 20, code_unknown 5, instrumented_never_observed 4. 56 flagged (32 priority, 24 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Dashboard - Campaign Plan: Community Events Requested | orphaned_firing |  | 30d=138; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 1 orphaned-firing / not-in-use still firing | Dashboard - Campaign Plan: Community Events Displayed | orphaned_firing |  | 30d=126; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 1 orphaned-firing / not-in-use still firing | Dashboard - Campaign Plan: Community Events Results Received | orphaned_firing |  | 30d=126; last_seen 2026-06-27; PR https://github.com/thegoodparty/omni/pull/54 |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Save | orphaned_firing |  | 30d=62; last_seen 2026-07-07 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation - Dashboard: Click Website | orphaned_firing |  | 30d=58; last_seen 2026-06-25 |  |
| 1 orphaned-firing / not-in-use still firing | Profile - Why Running: Click Save | orphaned_firing |  | 30d=37; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 |  |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Activated | orphaned_firing | yes | 30d=17; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Profile - Policy Priorities: Click Save | orphaned_firing |  | 30d=16; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/1778 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Splash Page: Click upgrade | orphaned_firing | yes | 30d=11; last_seen 2026-06-18 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Committee Check Page: Hover "Upload" help | orphaned_firing |  | 30d=10; last_seen 2026-06-18; PR https://github.com/thegoodparty/omni/pull/1132 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade: Confirm office | orphaned_firing |  | 30d=9; last_seen 2026-06-18 |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Account Settings: Click Send Email | orphaned_firing |  | 30d=7; last_seen 2026-07-02 |  |
| 1 orphaned-firing / not-in-use still firing | Onboarding V2 - New Campaign Context Viewed | orphaned_firing | yes | 30d=6; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/151 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Account - Pro Subscription Canceled | orphaned_firing |  | 30d=5; last_seen 2026-07-07; PR https://github.com/thegoodparty/omni/pull/920 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Committee Check Page: Click next | orphaned_firing |  | 30d=4; last_seen 2026-06-18 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Service Agreement Page: Click finish | orphaned_firing |  | 30d=3; last_seen 2026-06-18 |  |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=3; last_seen 2026-07-13 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Splash Page: Exit | orphaned_firing |  | 30d=2; last_seen 2026-06-16 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade - Committee Check Page: Click back | orphaned_firing |  | 30d=2; last_seen 2026-06-17 |  |
| 1 orphaned-firing / not-in-use still firing | Pro Upgrade: Click Go to Stripe | orphaned_firing |  | 30d=1; last_seen 2026-06-18 |  |
| 1 orphaned-firing / not-in-use still firing | Navigation Top - Avatar Dropdown: Click Settings | orphaned_firing |  | 30d=1; last_seen 2026-06-22 |  |
| 1 orphaned-firing / not-in-use still firing | Win Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 |  |
| 4 anomaly drop, active | [Experiment] Exposure | active |  | 30d=212319; week 2245 vs base 64828.0; last_seen 2026-07-15 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=7; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 5 intent divergence | Onboarding V2 - Resources Viewed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 5 intent divergence | Onboarding V2 - Resources Completed | deprecating | yes | 30d=0; last_seen 2026-06-10; PR https://github.com/thegoodparty/omni/pull/2002 | declared in-use but code removed + quiet |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 7 instrumented, never observed | Briefing Assistant - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Community Issues - Dispatch Skipped | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/701 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (24)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Account - Pro Subscription Confirmed · Payment - Completed · Click to Call CTA Viewed · Voter Data - Need Help: Submit · Profile - Running Against: Cancel Edit · Voter Data - File Detail - Learn & Take Action: Click Read More · Polls - Expand Poll Recommendations Completed · Navigation - Dashboard: Click Community · Download Voter File Failure · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · Polls - Poll Preview Completed · Profile - Running Against: Submit Edit · Payment - Schedule and Pay Viewed · Polls - Expand Poll Review Viewed · AI Assistant - Chat: Click thumbs down · Payment - Review and Pay Screen Viewed · AI Assistant - Chat History: Click menu · Profile - Running Against: Click Edit · Profile - Top Issues: Cancel Edit · Click to Call Phone Submitted · Click to Call CTA Clicked · Content Builder - Editor: Open Kebab Menu

### Changes since last run

- new: 21 (see flagged table)
- escalated: Onboarding V2 - New Campaign Context Viewed, Onboarding V2 - Resources Completed, Onboarding V2 - Resources Viewed
- resolved: 43 (see flagged table)
- still open: 32 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 428/445 (96%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Voter Outreach - 10DLC Compliance PIN Sent
- Other non-system events missing a description: 16 (not listed).

### Watchlist proposals (self-healing)

105 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - 10DLC Compliance Candidate Profile Submitted", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Community Issues - Trending Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issues Refreshed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Pro Upgrade - Filing Details Submit Error", product: win, family: win_pro_upgrade, floor: null, owner: TBD}
  - {event: "Community Issues - Ask AI Started", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Top Issue Priority Changed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Prioritize Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Community Issues - Run Poll Clicked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - List Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Issue Detail Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - Initial Issues Generated", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Community Issues - High Priority Trending Issue Created", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Viewed", product: serve, family: serve, floor: null, owner: TBD}
```
(90 more — see the JSON report.)

## 2026-07-13

Basis: complete weeks before 2026-07-13. 479 events — active 347, dormant 67, system 39, retired 20, orphaned_firing 3, instrumented_never_observed 2, code_unknown 1. 78 flagged (56 priority, 22 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Activated | orphaned_firing | yes | 30d=17; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Onboarding V2 - New Campaign Context Viewed | active | yes | 30d=7; last_seen 2026-06-25; call_sites=0 (removed 2026-06-25); PR https://github.com/thegoodparty/omni/pull/151 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Dashboard - Candidate Dashboard Viewed | active | yes | 30d=2; last_seen 2026-06-13; call_sites=0 (removed 2026-06-11); PR https://github.com/thegoodparty/omni/pull/708 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Settings - Personal Info: Click Upload | active |  | 30d=2; last_seen 2026-07-09 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Win Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 |  |
| 1 orphaned-firing / not-in-use still firing | Onboarding V2 - New Campaign Context Completed | active | yes | 30d=1; last_seen 2026-06-15; call_sites=0 (removed 2026-06-25); PR https://github.com/thegoodparty/omni/pull/151 | declared not-in-use but still firing |
| 2 call site removed, name constant remains | Settings - Delete Account: Cancel Delete | dormant |  | 30d=0; last_seen 2026-04-01; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Onboarding - Path To Victory Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Onboarding - Party Step: Click Submit | dormant | yes | 30d=0; last_seen 2026-05-07; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Settings - Delete Account: Click Delete | dormant |  | 30d=0; last_seen 2026-04-17; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Onboarding - Pledge Step: Click Submit | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09) |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Submit Edit | dormant |  | 30d=0; last_seen 2026-06-04; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Onboarding: Click Finish Later | dormant | yes | 30d=0; last_seen 2026-05-06; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Set Password: Click Set Password | dormant |  | 30d=0; last_seen 2026-04-16; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/513 |  |
| 2 call site removed, name constant remains | Onboarding - Candidate Affiliation Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Onboarding - Office Selection Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Click Edit | dormant |  | 30d=0; last_seen 2026-06-06; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Sign In: Click Create Account | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Account - Password Reset Completed | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Onboarding - Pledge Step: Click Ask a Question | dormant | yes | 30d=0; last_seen 2025-08-18; call_sites=0 (removed 2025-08-15) |  |
| 2 call site removed, name constant remains | Onboarding - Welcome Completed | dormant | yes | 30d=0; last_seen 2026-06-08; call_sites=0 (removed 2026-06-08); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Sign Up: Click Login | dormant | yes | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Onboarding - Candidate Pledge Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/920 |  |
| 2 call site removed, name constant remains | Onboarding - Ballot Status Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Pro Upgrade - Committee Check Page: Hover "Name of Campaign Committee" help | dormant |  | 30d=0; last_seen 2026-06-12; call_sites=0 (removed 2026-06-19); PR https://github.com/thegoodparty/omni/pull/1132 |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Submit | dormant | yes | 30d=0; last_seen 2025-06-24; call_sites=0 (removed 2025-06-13) |  |
| 2 call site removed, name constant remains | Onboarding - Path To Victory Updated | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Profile - Why Section: Click Save | dormant |  | 30d=0; last_seen 2026-06-06; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Click Finish Entering Issues | dormant |  | 30d=0; last_seen 2026-06-07; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Onboarding - Party Selection Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Issues | dormant |  | 30d=0; last_seen 2025-10-03; call_sites=0 (removed 2025-10-08); PR https://github.com/thegoodparty/omni/pull/733 |  |
| 2 call site removed, name constant remains | Profile - Fun Fact: Click Save | dormant |  | 30d=0; last_seen 2026-06-07; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Account - Password Set Completed | dormant |  | 30d=0; last_seen 2026-03-05; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/888 |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Submit Delete | dormant |  | 30d=0; last_seen 2026-05-11; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Onboarding - Know Your Voters Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1804 |  |
| 2 call site removed, name constant remains | Sign In: Click Forgot Password | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0; PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Settings - Delete Account: Submit Delete | dormant |  | 30d=0; last_seen 2026-04-17; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Onboarding - Pledge Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Cancel Delete | dormant |  | 30d=0; last_seen 2026-02-03; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Onboarding - Complete Step: Click Go to Dashboard | dormant | yes | 30d=0; last_seen 2026-05-07; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Settings - Password: Click Save | dormant |  | 30d=0; last_seen 2026-04-16; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Click Delete | dormant |  | 30d=0; last_seen 2026-05-11; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Pro Upgrade - Service Agreement Page: Click back | dormant |  | 30d=0; last_seen 2026-05-25; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Pro Upgrade - Committee Check Page: Toggle EIN requirement | dormant |  | 30d=0; last_seen 2026-03-12; call_sites=0 (removed 2026-03-11) |  |
| 2 call site removed, name constant remains | Onboarding - Path To Victory Errored | dormant | yes | 30d=0; last_seen 2026-06-07; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Resources Viewed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0; PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Onboarding V2 - Resources Completed | dormant | yes | 30d=0; last_seen 2026-06-10; call_sites=0 (removed 2026-06-10); PR https://github.com/thegoodparty/omni/pull/2002 |  |
| 2 call site removed, name constant remains | Contacts - Column Edited | dormant |  | 30d=0; last_seen 2025-12-18; call_sites=0 (removed 2026-02-08); PR https://github.com/thegoodparty/omni/pull/958 |  |
| 4 anomaly drop, active | [Experiment] Exposure | active |  | 30d=224345; week 2163 vs base 64828.0; last_seen 2026-07-12 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=8; week 1 vs base 30.8; last_seen 2026-06-30 |  |
| 6 dormant (elevated) | Onboarding - Registration Completed | dormant | yes | 30d=0; last_seen 2026-04-20; PR https://github.com/thegoodparty/omni/pull/708 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (22)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Navigation - Dashboard: Click Community · schedule_campaign_image_too_large · Profile - Running Against: Click Edit · Voter Data - Need Help: Submit · Download Voter File Failure · Profile - Running Against: Submit Edit · AI Assistant - Chat: Click thumbs down · AI Assistant - Chat History: Click menu · Profile - Top Issues: Cancel Edit · Click to Call CTA Viewed · Profile - Running Against: Cancel Edit · AI Assistant - Chat History: Click delete · Polls - Expand Poll Recommendations Completed · Polls - Poll Preview Completed · Payment - Schedule and Pay Viewed · Payment - Completed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Content Builder - Editor: Open Kebab Menu · Click to Call CTA Clicked · Click to Call Phone Submitted

### Changes since last run

- new: 17 (see flagged table)
- escalated: Onboarding - Ballot Status Completed, Onboarding - Candidate Affiliation Completed, Onboarding - Candidate Pledge Completed, Onboarding - Know Your Voters Completed, Onboarding - Office Selection Completed, Onboarding - Party Selection Completed, Onboarding - Path To Victory Completed, Onboarding - Path To Victory Errored, Onboarding - Path To Victory Updated, Onboarding - Pledge Completed, Onboarding - Welcome Completed, Settings - Personal Info: Click Upload
- resolved: 10 DLC Compliance - Registration Submitted, Content Builder - Editor: Submit Translate, Profile - Candidate Profile: Submit Success, Profile - Running Against: Click Delete, Win - Opponent Profile Viewed, Win - Opponent Research Started, Win - Opponent Upgrade Viewed, Win - Opponents Manually Added
- still open: 49 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 428/438 (98%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): none
- Other non-system events missing a description: 10 (not listed).

### Watchlist proposals (self-healing)

56 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Voter Outreach - 10DLC Compliance PIN Sent", product: win, family: win_voter_outreach, floor: null, owner: TBD}
  - {event: "Dashboard - Campaign Plan: Plan Shared", product: win, family: win_dashboard, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Party Designation Blocked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Welcome Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Term Dates Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Party Designation Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Status Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Onboarding - Magic Link Sent", product: win, family: win_onboarding, floor: null, owner: TBD}
```
(41 more — see the JSON report.)

## 2026-07-01

Basis: complete weeks before 2026-06-29. 473 events — active 361, dormant 43, system 39, retired 18, instrumented_never_observed 6, orphaned_firing 5, code_unknown 1. 69 flagged (52 priority, 17 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Dashboard - Candidate Dashboard Viewed | active | yes | 30d=3861; last_seen 2026-06-13; call_sites=0 (removed 2026-06-11); PR https://github.com/thegoodparty/omni/pull/708 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Ballot Status Completed | active | yes | 30d=220; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Party Selection Completed | active | yes | 30d=193; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Candidate Affiliation Completed | active | yes | 30d=193; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/920 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Welcome Completed | active | yes | 30d=189; last_seen 2026-06-08; call_sites=0 (removed 2026-06-08); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Office Selection Completed | active | yes | 30d=157; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Pledge Completed | active | yes | 30d=146; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Candidate Pledge Completed | active | yes | 30d=146; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/920 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Path To Victory Updated | active | yes | 30d=141; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Path To Victory Completed | active | yes | 30d=138; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Know Your Voters Completed | active | yes | 30d=132; last_seen 2026-06-10; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1804 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Activated | orphaned_firing | yes | 30d=17; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Onboarding - Path To Victory Errored | active | yes | 30d=7; last_seen 2026-06-07; call_sites=0 (removed 2026-06-09); PR https://github.com/thegoodparty/omni/pull/1790 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Onboarding V2 - New Campaign Context Viewed | active | yes | 30d=7; last_seen 2026-06-25; call_sites=0 (removed 2026-06-25); PR https://github.com/thegoodparty/omni/pull/151 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | 10 DLC Compliance - Registration Submitted | orphaned_firing | yes | 30d=5; last_seen 2026-06-05; PR https://github.com/thegoodparty/omni/pull/1049 |  |
| 1 orphaned-firing / not-in-use still firing | Profile - Candidate Profile: Submit Success | orphaned_firing |  | 30d=3; last_seen 2026-06-05; PR https://github.com/thegoodparty/omni/pull/1769 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Onboarding V2 - New Campaign Context Completed | active | yes | 30d=1; last_seen 2026-06-15; call_sites=0 (removed 2026-06-25); PR https://github.com/thegoodparty/omni/pull/151 | declared not-in-use but still firing |
| 1 orphaned-firing / not-in-use still firing | Win Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=1; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/318 |  |
| 2 call site removed, name constant remains | Account - Password Reset Requested | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0; PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Sign In: Click Create Account | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Settings - Delete Account: Cancel Delete | dormant |  | 30d=0; last_seen 2026-04-01; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Account - Password Reset Completed | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/710 |  |
| 2 call site removed, name constant remains | Settings - Delete Account: Submit Delete | dormant |  | 30d=0; last_seen 2026-04-17; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Schedule Text Campaign: Submit | dormant | yes | 30d=0; last_seen 2025-06-24; call_sites=0 (removed 2025-06-13) |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Cancel Delete | dormant |  | 30d=0; last_seen 2026-02-03; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Onboarding - Party Step: Click Submit | dormant | yes | 30d=0; last_seen 2026-05-07; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Onboarding - Complete Step: Click Go to Dashboard | dormant | yes | 30d=0; last_seen 2026-05-07; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Settings - Password: Click Save | dormant |  | 30d=0; last_seen 2026-04-16; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Settings - Delete Account: Click Delete | dormant |  | 30d=0; last_seen 2026-04-17; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Onboarding - Pledge Step: Click Ask a Question | dormant | yes | 30d=0; last_seen 2025-08-18; call_sites=0 (removed 2025-08-15) |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Click Delete | dormant |  | 30d=0; last_seen 2026-05-11; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Navigation - Dashboard: Click Issues | dormant |  | 30d=0; last_seen 2025-10-03; call_sites=0 (removed 2025-10-08); PR https://github.com/thegoodparty/omni/pull/733 |  |
| 2 call site removed, name constant remains | Onboarding: Click Finish Later | dormant | yes | 30d=0; last_seen 2026-05-06; call_sites=0 (removed 2026-05-05) |  |
| 2 call site removed, name constant remains | Account - Password Set Completed | dormant |  | 30d=0; last_seen 2026-03-05; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/888 |  |
| 2 call site removed, name constant remains | Set Password: Click Set Password | dormant |  | 30d=0; last_seen 2026-04-16; call_sites=0 (removed 2026-04-16); PR https://github.com/thegoodparty/omni/pull/513 |  |
| 2 call site removed, name constant remains | Profile - Top Issues: Submit Delete | dormant |  | 30d=0; last_seen 2026-05-11; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Pro Upgrade - Service Agreement Page: Click back | dormant |  | 30d=0; last_seen 2026-05-25; call_sites=0 (removed 2026-06-19) |  |
| 2 call site removed, name constant remains | Pro Upgrade - Committee Check Page: Toggle EIN requirement | dormant |  | 30d=0; last_seen 2026-03-12; call_sites=0 (removed 2026-03-11) |  |
| 2 call site removed, name constant remains | Sign In: Click Forgot Password | dormant |  | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Settings - Personal Info: Click Upload | dormant |  | 30d=0; last_seen 2026-04-19; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Sign Up: Click Login | dormant | yes | 30d=0; last_seen 2026-04-20; call_sites=0 (removed 2026-04-16) |  |
| 2 call site removed, name constant remains | Contacts - Column Edited | dormant |  | 30d=0; last_seen 2025-12-18; call_sites=0 (removed 2026-02-08); PR https://github.com/thegoodparty/omni/pull/958 |  |
| 4 anomaly drop, active | Voter Data - File Detail: Click Custom File Info Icon | active |  | 30d=124; week 1 vs base 59.0; last_seen 2026-06-30 |  |
| 6 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 6 dormant (elevated) | Onboarding - Registration Completed | dormant | yes | 30d=0; last_seen 2026-04-20; PR https://github.com/thegoodparty/omni/pull/708 |  |
| 7 instrumented, never observed | Win - Opponent Activity Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Profile Viewed | instrumented_never_observed |  | 30d=0 |  |
| 7 instrumented, never observed | Win - Opponent Research Started | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/557 |  |
| 7 instrumented, never observed | Win - Opponent Upgrade Viewed | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/557 |  |
| 7 instrumented, never observed | Win - Opponents Manually Added | instrumented_never_observed |  | 30d=0; PR https://github.com/thegoodparty/omni/pull/557 |  |
| 7 instrumented, never observed | Win - Self Research Completed | instrumented_never_observed |  | 30d=0 |  |

**Dormant tail (17)** — code present, 0 fires/30d, not elevated: Account - Pro Subscription Confirmed · Click to Call CTA Viewed · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Navigation - Dashboard: Click Community · Download Voter File Failure · AI Assistant - Chat History: Click delete · schedule_campaign_image_too_large · AI Assistant - Chat: Click thumbs down · AI Assistant - Chat History: Click menu · Content Builder - Editor: Submit Translate · Polls - Expand Poll Recommendations Completed · Click to Call Phone Submitted · Click to Call CTA Clicked · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Content Builder - Editor: Open Kebab Menu

### Changes since last run

- new: none
- escalated: none
- resolved: none
- still open: 69 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 382/428 (89%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Dashboard - Campaign Plan Generation Completed · Dashboard - Campaign Plan Viewed · Onboarding - Magic Link Clicked · Onboarding - Magic Link Sent · Serve Onboarding - Confirm Viewed · Serve Onboarding - Know Your Constituents Completed · Serve Onboarding - Know Your Constituents Viewed · Serve Onboarding - Office Completed · Serve Onboarding - Office Status Viewed · Serve Onboarding - Office Viewed · Serve Onboarding - Party Designation Blocked · Serve Onboarding - Party Designation Viewed · Serve Onboarding - Pledge Completed · Serve Onboarding - Pledge Viewed · Serve Onboarding - Term Dates Viewed · Serve Onboarding - Welcome Viewed · Sign Up Clicked · Win Onboarding - Magic Link Sent
- Other non-system events missing a description: 28 (not listed).

### Watchlist proposals (self-healing)

58 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Serve Onboarding - Confirm Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Party Designation Blocked", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Welcome Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Term Dates Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Party Designation Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Status Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Onboarding - Magic Link Sent", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding - Magic Link Clicked", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Net New Completed", product: serve, family: serve, floor: null, owner: TBD}
```
(43 more — see the JSON report.)

## 2026-06-26

Basis: complete weeks before 2026-06-22. 455 events — active 338, dormant 42, system 39, code_unknown 14, retired 12, deprecating 6, orphaned_firing 4. 50 flagged (16 priority, 34 dormant tail).

### Flagged (ranked)

| rank | event | status | elev | evidence | divergence |
| --- | --- | --- | --- | --- | --- |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Activated | orphaned_firing | yes | 30d=17; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | 10 DLC Compliance - Registration Submitted | orphaned_firing | yes | 30d=9; last_seen 2026-06-05; PR https://github.com/thegoodparty/omni/pull/1049 |  |
| 1 orphaned-firing / not-in-use still firing | Serve Onboarding - Magic Link Sent | orphaned_firing | yes | 30d=3; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/198 |  |
| 1 orphaned-firing / not-in-use still firing | Profile - Candidate Profile: Submit Success | orphaned_firing |  | 30d=3; last_seen 2026-06-05; PR https://github.com/thegoodparty/omni/pull/1769 |  |
| 2 anomaly drop, active (elevated) | Schedule Text Campaign - Audience: Enter Audience Request | active | yes | 30d=1474; week 14 vs base 410.5; last_seen 2026-06-24 |  |
| 2 anomaly drop, active (elevated) | Onboarding - Office Step: Click Next | active | yes | 30d=244; week 4 vs base 84.2; last_seen 2026-06-25 |  |
| 3 anomaly drop, active | Candidate Website - Edited | active |  | 30d=129; week 2 vs base 40.5; last_seen 2026-06-25; PR https://github.com/thegoodparty/omni/pull/788 |  |
| 3 anomaly drop, active | Candidate Website - Continued | active |  | 30d=79; week 1 vs base 35.8; last_seen 2026-06-24; PR https://github.com/thegoodparty/omni/pull/788 |  |
| 5 dormant (elevated) | Onboarding - User Created | dormant | yes | 30d=0; last_seen 2026-04-17; PR https://github.com/thegoodparty/omni/pull/319 |  |
| 5 dormant (elevated) | Schedule Text Campaign: Submit | dormant | yes | 30d=0; last_seen 2025-06-24 |  |
| 5 dormant (elevated) | Onboarding - Party Step: Click Submit | dormant | yes | 30d=0; last_seen 2026-05-07 |  |
| 5 dormant (elevated) | Onboarding - Complete Step: Click Go to Dashboard | dormant | yes | 30d=0; last_seen 2026-05-07 |  |
| 5 dormant (elevated) | Onboarding - Pledge Step: Click Ask a Question | dormant | yes | 30d=0; last_seen 2025-08-18 |  |
| 5 dormant (elevated) | Onboarding - Registration Completed | dormant | yes | 30d=0; last_seen 2026-04-20; PR https://github.com/thegoodparty/omni/pull/708 |  |
| 5 dormant (elevated) | Onboarding: Click Finish Later | dormant | yes | 30d=0; last_seen 2026-05-06 |  |
| 5 dormant (elevated) | Sign Up: Click Login | dormant | yes | 30d=0; last_seen 2026-04-20 |  |

**Dormant tail (34)** — code present, 0 fires/30d, not elevated: Account - Password Reset Requested · Sign In: Click Create Account · Account - Pro Subscription Confirmed · Settings - Delete Account: Cancel Delete · Contacts - Column Edited · Account - Password Reset Completed · Settings - Delete Account: Submit Delete · Contacts - Segment Deleted · Profile - Running Against: Click Delete · Profile - Running Against: Cancel Edit · Profile - Top Issues: Cancel Delete · Settings - Password: Click Save · Settings - Delete Account: Click Delete · Navigation - Dashboard: Click Community · Download Voter File Failure · schedule_campaign_image_too_large · Profile - Top Issues: Click Delete · Navigation - Dashboard: Click Issues · Account - Password Set Completed · Set Password: Click Set Password · Profile - Top Issues: Submit Delete · Pro Upgrade - Service Agreement Page: Click back · AI Assistant - Chat: Click thumbs down · Content Builder - Editor: Open Kebab Menu · Pro Upgrade - Committee Check Page: Toggle EIN requirement · Sign In: Click Forgot Password · Settings - Personal Info: Click Upload · Content Builder - Editor: Submit Translate · Click to Call CTA Viewed · Polls - Expand Poll Recommendations Completed · Polls - Expand Poll Review Viewed · Payment - Review and Pay Screen Viewed · Click to Call Phone Submitted · Click to Call CTA Clicked

### Changes since last run

- new: 50 (see flagged table)
- resolved: none
- still open: 0 event(s)

### Metadata completeness (description field)

- Non-system events with a description: 248/416 (60%). Remaining are blank pending the historical backfill.
- Onboarding / activation / compliance missing a description (fill first): Campaign Plan - Weekly Tasks Digest · Campaign Plan V2 - Community Events Generation Completed · Campaign Plan V2 - Community Events Generation Started · Campaign Plan V2 - Media Generation Completed · Campaign Plan V2 - Media Generation Started · Campaign Plan V2 - Opportunities & Challenges Generation Completed · Campaign Plan V2 - Opportunities & Challenges Generation Started · Campaign Plan V2 - Opposition Research Generation Completed · Campaign Plan V2 - Opposition Research Generation Started · Campaign Plan V2 - Strategy Race Changed · Dashboard - Campaign Plan Generation Completed · Dashboard - Campaign Plan Viewed · Onboarding - Ballot Status Completed · Onboarding - Know Your Voters Completed · Onboarding - Magic Link Clicked · Onboarding - Magic Link Sent · Onboarding - Office Selection Completed · Onboarding - Party Selection Completed · Onboarding - Path To Victory Completed · Onboarding - Path To Victory Errored · Onboarding - Path To Victory Updated · Onboarding - Pledge Completed · Onboarding - Welcome Completed · Onboarding V2 - Ballot Status Completed · Onboarding V2 - Ballot Status Viewed · Onboarding V2 - Campaign Manager Clicked · Onboarding V2 - Community Events Displayed · Onboarding V2 - Community Events Requested · Onboarding V2 - Community Events Results Received · Onboarding V2 - Media Displayed · Onboarding V2 - Media Requested · Onboarding V2 - Media Results Received · Onboarding V2 - New Campaign Context Completed · Onboarding V2 - New Campaign Context Viewed · Onboarding V2 - Office Completed · Onboarding V2 - Office Next Clicked · Onboarding V2 - Office Viewed · Onboarding V2 - Party Designation Blocked · Onboarding V2 - Party Designation Completed · Onboarding V2 - Party Designation Viewed · Onboarding V2 - Plan Downloaded · Onboarding V2 - Plan Shared · Onboarding V2 - Pledge Completed · Onboarding V2 - Pledge Submit Clicked · Onboarding V2 - Pledge Viewed · Onboarding V2 - Resources Completed · Onboarding V2 - Resources Viewed · Onboarding V2 - Strategic Landscape Displayed · Onboarding V2 - Strategic Landscape Requested · Onboarding V2 - Strategic Landscape Results Received · Onboarding V2 - Voter Insights Completed · Onboarding V2 - Voter Insights Viewed · Onboarding V2 - Votes Needed Calculated · Onboarding V2 - Votes Needed Completed · Onboarding V2 - Votes Needed Failed · Onboarding V2 - Votes Needed Viewed · Onboarding V2 - Welcome Viewed · Serve Onboarding - BR Suggestion Changed · Serve Onboarding - Know Your Constituents Completed · Serve Onboarding - Know Your Constituents Viewed · Serve Onboarding - Magic Link Activated · Serve Onboarding - Magic Link Sent · Serve Onboarding - Net New Completed · Serve Onboarding - Office Completed · Serve Onboarding - Office Status Viewed · Serve Onboarding - Office Viewed · Serve Onboarding - Party Designation Viewed · Serve Onboarding - Pledge Completed · Serve Onboarding - Pledge Viewed · Serve Onboarding - Term Dates Viewed · Serve Onboarding - Welcome Viewed · Sign Up Clicked · Win Onboarding - Magic Link Sent
- Other non-system events missing a description: 95 (not listed).

### Watchlist proposals (self-healing)

58 event(s) in a watched family, first seen in the last 90d, not yet on the watchlist. Triage in the runbook (add real funnel/activation milestones; skip UI micro-interactions), confirm in code, then paste the agreed rows into `monitored_events.yaml`:

```yaml
  - {event: "Serve Onboarding - Pledge Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Pledge Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Know Your Constituents Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Welcome Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Term Dates Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Party Designation Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Status Viewed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Office Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Onboarding - Magic Link Sent", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Onboarding - Magic Link Clicked", product: win, family: win_onboarding, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Net New Completed", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - Magic Link Sent", product: serve, family: serve, floor: null, owner: TBD}
  - {event: "Serve Onboarding - BR Suggestion Changed", product: serve, family: serve, floor: null, owner: TBD}
```
(43 more — see the JSON report.)
