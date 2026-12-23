---
title: Design policy replays hold code evidence fixed and run from trusted main
status: active
decided_by: [oakinh]
date: 2026-12-23
code: ['#4732']
scope:
  - .github/workflows/pr-review.yml
  - packages/pr-review/**
supersedes: []
superseded_by:
---

# Design policy replays hold code evidence fixed and run from trusted main

## Decision

Product design rules, learned decisions, and dated exceptions are editable
policy. Keep the historical source and component/token references fixed when
comparing policy inputs. Keep human-confirmed findings in separate case data.
On a policy PR, run the trusted reviewer with both current and proposed text,
and flag reproducible new failures before design revises the rule or case.

The model can request bounded reads and literal searches of allowed source at
the base and head Git objects. The tools expose no shell or host filesystem,
and the answer key stays outside their roots. The final structured response
has no tools and still must quote eligible additions from the original diff.
The policy job never executes PR code. These choices preserve the trusted-base
boundary in [the original reviewer ADR](2026-12-17-advisory-pr-review-runs-from-the-trusted-base.md).

## Alternatives rejected

- Freeze policy with each case: protects old labels but makes rule edits
  ineffective as a way to improve the reviewer's performance on known changes.
- Use a shell in a checked-out PR worktree: requires process, network, and
  filesystem isolation to expose capabilities the reviewer does not need.
- Require an exhaustive list of findings: hides the difference between an
  invalid extra and a valid issue a human has yet to label.
