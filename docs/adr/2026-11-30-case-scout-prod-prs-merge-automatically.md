---
title: The case scout's prod PRs merge automatically once every new case is stable and the review bot approves; dev PRs stay drafts
status: superseded
decided_by: [dealvz]
date: 2026-11-30
code: ['#4118']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/src/chats/general/campaign-manager/campaign_assistant.eval.ts
  - packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff.eval.ts
  - packages/gp-api/deploy/index.ts
  - packages/gp-api/deploy/gp-api-secret-keys.ts
supersedes: [2026-11-25-case-scout-sends-to-delegate-in-prod.md]
superseded_by: 2026-12-09-the-pr-guard-runs-preview-backed-assertions.md
---

# The case scout's prod PRs merge automatically once every new case is stable and the review bot approves; dev PRs stay drafts

## Decision

A PR the Delegate swarm opens from a prod batch is opened ready for review and
merges with no person merging it. Delegate turns on GitHub auto-merge (merge
commit) only once the Case stability check reports every case the PR adds
stable (`docs/adr/2026-12-02-new-eval-cases-must-tie-ten-times.md`). A flaky
case is removed in a new commit and the rest are checked again; if none is
left, Delegate closes the PR. An unchecked case stays and blocks auto-merge.
Each flaky or unchecked case is posted to #product-chats-digest. The review
bot reviews and approves non-draft PRs from Delegate's app, which gives main
its one required approval. A dev batch's PR stays a draft with [dev] in the
title and never merges; the stability check skips it, so it gets no
stability comment, no Slack note and no auto-merge. The rest
of the record this replaces still holds: sending is on in dev and prod, and
previews never hold the webhook keys.

## Context

Decided at standup on 2026-11-30. A case PR only appends cases to the two
judged chat suites (the handoff's dev test, #4116, touched nothing else), so
a merge changes no agent and nothing a user sees. The earlier record kept a
person on every merge as a stopgap for the one risk that is hard to undo: a
case that is not fully de-identified reaching omni, which is public. A merge
gate never covered that risk, because a PR is public the moment Delegate opens
it. What covers it is the gate inside gp-api, which every string passes before
it leaves (denylist, copied-text and contact checks, a second read against the
real chat), with the de-identifier suite at zero leaks on three consecutive
full runs. The other risk of an unread merge is a weak case, and its fix
belongs in the scout's prompts, not in each PR. A case that reads WORSE or
BETTER with nothing changed is a different risk: it makes the PR guard raise
false alarms on unrelated PRs. The stability check, added on 2026-12-02,
keeps such a case out before the merge rather than after it.

## Alternatives rejected

- **Keep a person merging every PR.** It keeps a case out of the judged
  suites, not out of public view, so it adds a daily chore without covering
  the privacy risk.
- **Merge dev PRs too.** A dev batch can come from staff testing on dev, and
  its PR is a test of the handoff, not a set of cases anyone expects to score.

## Revisit if

A merged case is found to carry an identifying detail, merged cases turn out
weak often enough to cost more than reading them would, or the scout expands
to agents whose cases are harder to judge than a chat's.
