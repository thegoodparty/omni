---
title: A deliberate webhook redelivery is marked with a retry hint, not paged as a fault
status: active
decided_by: [agent]
date: 2026-12-11
code: ['#<PR>']
scope:
  - packages/gp-api/src/exceptions/http-exception.filter.ts
  - packages/gp-api/src/exceptions/webhookRedelivery.exception.ts
  - packages/gp-api/src/payments/services/purchase.service.ts
  - packages/gp-api/deploy/components/alerting/route-alerts.ts
supersedes: []
superseded_by:
---

# A deliberate webhook redelivery is marked with a retry hint, not paged as a fault

## Decision

A handler that answers non-2xx **because it wants the sender to deliver the
same event again** carries a type that `HttpExceptionFilter` turns into a
`Retry-After` header, and that header is what keeps the reply out of the route
alerts. This is the read shed's invariant from
`2026-12-08-read-shed-is-marked-and-paged-once.md` applied to the second member
of its class rather than a new rule: both generated route rules already ignore
any reply whose completion line carries `response_retryAfter`
(`deploy/components/alerting/route-alerts.ts`), so no rule or Pulumi change is
needed, and no exception message is matched.

The first member is the election read cap's `503`. The second is the Stripe
webhook's Win SMS hold guard: an authentic `checkout.session.completed` it
cannot fulfil yet is rethrown as a 500 so Stripe redelivers, which is the
correct answer and must not page. The mark is a class
(`WebhookRedeliveryRequestedException`), not a status code and not the guard's
sentence, so the next handler that asks to be retried reuses it.

The reply stays a **500**. A 2xx would ack work that was never done, and a 4xx
is acked by the sender as a permanent rejection instead of retried. The status
says "failed"; the retry hint says "deliberately, and here is when to come
back". Everything that pages on a genuine fault keeps paging: the same route's
vendor 502s carry no hint.

## Context

On 2026-12-11 one 500 on `POST /v1/payments/events` paged the route alert, and
Stripe replays a non-2xx every few hours for up to three days, so one stranded
checkout session can page again and again (ENG-11887). The throw is two months
old and deliberate — it stops gp-api fulfilling a hold-billed text purchase
whose authorization is not live, which would give the buyer a send nobody paid
for. Its own rationale names the assumption that made it safe: "a genuinely
never-authorized session just exhausts Stripe's bounded retries". Bounded for
Stripe, but every one of those retries is a monitored 5xx on a route whose rule
pages on the first error.

The read-shed record's "Revisit if" clause predicted exactly this: "anything
but the read cap starts answering with `Retry-After`". That is now true on
purpose, so this record answers the clause. The read-shed decision itself is
unchanged and stays active, which is why this is a new record and not an edit to
that one (`docs/adr/AGENTS.md`: supersede, don't edit).

## Alternatives rejected

- **Filter the route alert on the exception message.** The counted `Request
  completed` line carries only the status, size and retry hint, so the message
  is not on the line the rule reads; matching it would have required a logging
  change first, and it would have exempted the guard's sentence rather than the
  class.
- **Give the guard a 4xx or a 503.** A 4xx is acked as a permanent rejection
  and the send is stranded forever; 503 changes nothing the rule can see, since
  the rule is not status-based and would count it the same.
- **Cancel the stranded sessions instead.** That repairs this one incident and
  leaves the next stranded session paging again; the repair is tracked
  separately on ENG-11884 and does not replace this mark.
- **Reuse `ElectionReadShedException` for the webhook.** It answers 503, drops
  the error log, and reads as an election concept on a payments route. A shared
  marker class would have been a refactor of the only member that works today.

## Revisit if

The route rules stop treating `response_retryAfter` as the exemption, or a
handler starts answering a real fault with a retry hint — that field is what
would hide it, and a fault answers a status, never a hint.
