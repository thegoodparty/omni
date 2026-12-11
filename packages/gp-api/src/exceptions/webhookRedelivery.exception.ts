/**
 * A webhook handler's deliberate "deliver this event again": the event is
 * authentic and handled correctly, and the handler knows it cannot finish the
 * work yet. It must answer non-2xx so the sender retries, and it must say SO —
 * with a retry hint — because a bare 500 is indistinguishable from a fault to
 * everyone downstream of the reply.
 *
 * `HttpExceptionFilter` is the only writer of `Retry-After`, and both generated
 * route rules ignore any reply that carries one
 * (`deploy/components/alerting/route-alerts.ts`): "a reply that tells the
 * caller when to come back is not a fault"
 * (docs/adr/2026-12-08-read-shed-is-marked-and-paged-once.md, ENG-11848). The
 * first member of that class was the election read cap's refusal; this is the
 * second, and it keeps a deliberate retry out of the Stripe webhook's route
 * alert, which counted every redelivery of the same stranded checkout session
 * as a fresh fault (ENG-11887).
 *
 * It stays a plain `Error` and not an `HttpException` on purpose: the Stripe
 * webhook treats a non-`HttpException` as retryable, and an `HttpException`
 * with a 4xx is acked as a permanent content rejection instead of retried.
 * The 500 is the answer; the retry hint is the mark that says it is deliberate.
 *
 * Throw it only where BOTH hold:
 *  - the caller redelivers the same request (Stripe does; the browser
 *    redirect on `/v1/payments/purchase/complete-checkout-session` does not),
 *    and
 *  - a redelivery can change the outcome (a transient state, not a terminal
 *    one).
 *
 * Where either fails the refusal is a real fault and must answer a plain,
 * paging `Error`: a retry hint on it hides the fault from both route rules and
 * no rule reads the exception log line.
 */
export const WEBHOOK_REDELIVERY_RETRY_AFTER_SECONDS = 60

export class WebhookRedeliveryRequestedException extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds = WEBHOOK_REDELIVERY_RETRY_AFTER_SECONDS,
  ) {
    super(message)
    this.name = 'WebhookRedeliveryRequestedException'
  }
}
