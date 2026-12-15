---
title: A reply's one answer comes from the per-reply call, and its other topics still cluster by embedding
status: active
decided_by: [agent]
date: 2026-12-15
code: ['#4561']
scope:
  - packages/gp-ai/serve/hierarchical_discovery/stages/ai_message_processor.py
  - packages/gp-ai/serve/hierarchical_discovery/stages/hierarchical_cluster_engine.py
  - packages/gp-ai/serve/hierarchical_discovery/stages/cluster_analyzer.py
supersedes: []
superseded_by:
---

# A reply's one answer comes from the per-reply call, and its other topics still cluster by embedding

## Decision

Implements `2026-12-15-a-reply-counts-under-one-answer.md`. The per-reply
call that already splits a reply and files each statement also returns the
answer the whole reply leans to. Every statement that gives any answer is
filed under that lean. With no lean returned, statements that all agree
decide it; statements that disagree leave the reply with no clear answer.
A statement that gives no answer in an answered reply (another topic) stays
in embedding clustering, as before. A reply with no answer marks every
statement, and those form one group per question that the merger never
touches and whose theme prompt says no one in it picked an answer. The
group is published with `answer` null, so gp-api never counts it in the
split. Labels match ignoring case, spacing and punctuation.

## Context

Filing per statement let a split conditional reply land in two answer
groups. Unanswered statements clustered by embedding, and the theme rule
for such clusters asks the model to name the answer most give, so
cost-leaning conditional replies became a second switch theme.

## Alternatives rejected

- **Derive the lean from the statements alone.** A conditional reply's
  statements disagree by construction; only a read of the whole reply
  says which way it leans.
- **A separate call per reply for the lean.** The existing call already
  reads the whole reply.
- **Put every statement of an answered reply in its answer group.** It
  would bury other topics in the answer's summary, which the original
  record chose not to do.
