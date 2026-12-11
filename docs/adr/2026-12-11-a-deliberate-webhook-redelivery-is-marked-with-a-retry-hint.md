---
title: A deliberate webhook redelivery is marked with a retry hint, not paged as a fault
status: active
decided_by: [agent]
date: 2026-12-11
code: ['#4465']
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
`Retry-After` header, and that header keeps the reply out of the route alerts.
This is the read shed's invariant
(`2026-12-08-read-shed-is-marked-and-paged-once.md`) applied to the second
member of its class: both generated route rules already ignore a reply whose
completion line carries `response_retryAfter`
(`deploy/components/alerting/route-alerts.ts`), so no rule or Pulumi change is
needed, and no exception message is matched.

The first member is the election read cap's `503`. The second is the Stripe
webhook's Win SMS hold guard: an authentic `checkout.session.completed` it
cannot fulfil yet is rethrown as a 500 so Stripe redelivers. The mark is a class
(`WebhookRedeliveryRequestedException`), not a status code and not the guard's
sentence, so the next handler that asks to be retried reuses it.

The reply stays a **500**: a 2xx would ack work that was never done, and a 4xx
is acked by the sender as a permanent rejection instead of retried. The status
says "failed"; the retry hint says "deliberately, and here is when to come
back".

The mark is narrower than the throw. It claims the sender will rerun the
request and it can succeed then, so it needs BOTH a caller that redelivers and a
state a redelivery can change. The same guard is reached from the browser
redirect on `complete-checkout-session`, where nobody redelivers, and from
terminal PaymentIntent states (`canceled`, `requires_payment_method`) that no
redelivery can fix. Both keep a plain `Error` and keep paging; only the webhook
plus a transient state gets the hint.

A hold that reaches a terminal state still pages on every redelivery until the
stranded send is repaired under ENG-11884, and that page is intentional: it is
the only human signal that a paid order was never fulfilled.

## Context

On 2026-12-11 one 500 on `POST /v1/payments/events` paged the route alert, and
Stripe replays a non-2xx every few hours for up to three days, so one stranded
checkout session can page again and again (ENG-11887). The throw is two months
old and deliberate: it stops gp-api fulfilling a hold-billed text purchase whose
authorization is not live, which would give the buyer a send nobody paid for.
Its own rationale assumed "a genuinely never-authorized session just exhausts
Stripe's bounded retries". Bounded for Stripe, but every retry is a monitored
5xx on a route whose rule pages on the first error.

The read-shed record's "Revisit if" predicted exactly this ("anything but the
read cap starts answering with `Retry-After`"), so this record answers the
clause. The read-shed decision is unchanged and stays active, which is why this
is a new record and not an edit to that one (`docs/adr/AGENTS.md`: supersede,
don't edit).

## Alternatives rejected

- **Filter the route alert on the exception message.** The counted `Request
  completed` line carries only the status, size and retry hint; matching the
  message would have required a logging change first, and it would have exempted
  the guard's sentence rather than the class.
- **Give the guard a 4xx or a 503.** A 4xx is acked as a permanent rejection and
  the send is stranded forever; the rule is not status-based, so 503 counts the
  same.
- **Cancel the stranded sessions instead.** That repairs this one incident and
  leaves the next stranded session paging again; the repair is tracked on
  ENG-11884 and does not replace this mark.
- **Reuse `ElectionReadShedException` for the webhook.** It answers 503, drops
  the error log, and reads as an election concept on a payments route. A shared
  marker class would have been a refactor of the only member that works today.

## Revisit if

The route rules stop treating `response_retryAfter` as the exemption, or a
handler starts answering a real fault with a retry hint — that field is what
would hide it, and a fault answers a status, never a hint.
