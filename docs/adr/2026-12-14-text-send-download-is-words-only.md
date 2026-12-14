---
title: A text send's download is each reply's words and time, nothing that identifies who sent it
status: active
decided_by: [bryclevgp]
date: 2026-12-14
code: ['#4533']
scope:
  - packages/gp-api/src/constituentFeedback/services/feedbackNotesExport.service.ts
  - packages/gp-webapp/app/dashboard/issue-capture/**
---

# A text send's download is each reply's words and time, nothing that identifies who sent it

## Decision

`GET /v1/constituent-feedback/efforts/:outreachId/export` on a text send
(Serve or Win) writes one row per reply with words: `Replied at, Reply`.
No name, phone, person id, non-replier or opt-out. Replies that are only an
opt-out or empty are left out. It matches the priority download
(`2026-10-30-priority-theme-responses-words-only.md`), so the file an
official gets is the same shape from Priorities and from Outreach.

## Context

The text-send export listed every person texted with name, phone and
whether they replied. Download became the report page's main action, and
Bryan decided on 2026-12-14 that downloads are words only everywhere:
officials keep what people said, not a list of who said it, and the text
audience is voter-file data.

## Alternatives rejected

- **Keep names for an owner or campaign manager.** A download leaves the
  product, and the people the official needs to reach are already in the
  contacts page.
- **Words plus a person id.** An id joins back to the record, which is the
  thing the file should not carry.
