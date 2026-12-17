---
title: Plan checkout places buyers by billing address and taxes them with Stripe Tax
status: active
decided_by: [bryclevgp]
date: 2026-12-17
code: ['#4648']
scope:
  - packages/gp-api/src/vendors/stripe/services/stripe.service.ts
  - packages/gp-api/src/payments/services/purchase.service.ts
  - packages/gp-webapp/app/dashboard/purchase/components/CheckoutForm.tsx
---

# Plan checkout places buyers by billing address and taxes them with Stripe Tax

## Decision

Behind `win_plan_sales_tax`, every plan checkout (Pro, Team, the Team upgrade)
requires a full billing address, and Stripe Tax (`automatic_tax`) adds sales
tax on top of the price (`tax_behavior: 'exclusive'`). Stripe Tax only charges
where GoodParty holds an active registration, so with a California
registration alone, a buyer anywhere else pays no tax and sees the same
checkout. Tax is stored apart from the total on `campaign_plan_purchase.tax_cents`.

## Context

California taxes SaaS from 2027-01-01 (SB 122), and tax follows the buyer's
billing address. Plan checkout collected no address and charged no tax. The
CPA has not yet ruled whether the plan is software or a service, so the code
ships dark and the flag turns it on.

## Alternatives rejected

- **Address only for buyers whose IP is in California.** Tax law places the
  buyer by billing address, not IP, and Stripe advises against IP. VPNs and
  travel would miss real California buyers, and it needs IP geolocation the
  product does not have plus a second checkout path.
- **ZIP code only.** Stripe lists California as a state where a ZIP alone can
  pick the wrong local district rate.
- **A separate tax vendor (Anrok, Numeral, Avalara) or manual tax rates.** Plan
  checkout is already a Stripe Checkout session, Stripe Tax is one parameter
  on it, and manual rates vary by city and county.

## Revisit if

GoodParty registers in another state, or the CPA rules the plan should be
split into separately taxed invoice lines.
